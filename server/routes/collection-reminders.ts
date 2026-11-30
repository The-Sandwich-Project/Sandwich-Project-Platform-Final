import { Router } from 'express';
import { z } from 'zod';
import { eq, inArray } from 'drizzle-orm';
import { db } from '../db';
import { storage } from '../storage';
import { requirePermission } from '../middleware';
import { logger } from '../utils/production-safe-logger';
import { collectionReminderRecipients, hostContacts, hosts } from '@shared/schema';
import { getUserMetadata } from '@shared/types';
import { ALERT_CATALOG, ALERT_TYPES, isAlertType, type AlertType } from '@shared/alert-catalog';
import { getEffectivePrefs, upsertPrefs } from '../services/notifications/preferences';
import {
  getExpectedHostLocations,
  getReminderContacts,
  locationMatchesHostName,
  type ReminderContact,
} from '../weekly-monitoring';
import { isReminderContact, reminderTextBlocker } from '../utils/reminder-recipients';

/**
 * Admin view of who gets weekly collection reminders, and of one user's
 * text settings. Everything here needs USERS_EDIT.
 *
 *   GET  /locations             each location's reminder contacts, whether
 *                               each would get a text (and why not), and
 *                               the host contacts that can be picked
 *   PUT  /locations             set a location's picked contacts
 *   GET  /users/:userId         one user's text sign-up, per-alert settings,
 *                               and the locations they'd get reminders for
 *   PUT  /users/:userId/alerts  turn one alert's email/text on or off for them
 */
const router = Router();
router.use(requirePermission('USERS_EDIT'));

type AppUser = Awaited<ReturnType<typeof storage.getAllUsers>>[number];

function userName(u: AppUser): string {
  const full = [u.firstName, u.lastName].filter(Boolean).join(' ');
  return full || u.displayName || u.email || u.id;
}

function candidateFor(u: AppUser) {
  return {
    email: u.email,
    isActive: u.isActive,
    smsConsent: getUserMetadata(u).smsConsent,
  };
}

/**
 * Would this user get a collection reminder text, ignoring which location?
 * Null means yes; otherwise the reason they wouldn't.
 */
async function textBlockerFor(u: AppUser): Promise<string | null> {
  const blocker = reminderTextBlocker(candidateFor(u));
  if (blocker) return blocker;
  const prefs = await getEffectivePrefs(u.id, ALERT_TYPES.WEEKLY_COLLECTION_REMINDER);
  return prefs.smsEnabled ? null : 'Turned off weekly collection reminder texts';
}

function usersMatchingContact(users: AppUser[], contact: ReminderContact): AppUser[] {
  return users.filter((u) =>
    isReminderContact(
      { email: u.email, smsPhone: getUserMetadata(u).smsConsent?.phoneNumber },
      [contact]
    )
  );
}

router.get('/locations', async (_req, res) => {
  try {
    const [locations, hostRows, contactRows, pickedRows, users] = await Promise.all([
      getExpectedHostLocations(),
      db.select({ id: hosts.id, name: hosts.name }).from(hosts),
      db.select().from(hostContacts),
      db.select().from(collectionReminderRecipients),
      storage.getAllUsers(),
    ]);
    const hostName = new Map(hostRows.map((h) => [h.id, h.name]));
    const blockerCache = new Map<string, string | null>();
    const blockerOf = async (u: AppUser) => {
      if (!blockerCache.has(u.id)) blockerCache.set(u.id, await textBlockerFor(u));
      return blockerCache.get(u.id)!;
    };

    const toContactOption = (c: (typeof contactRows)[number]) => ({
      id: c.id,
      name: c.name,
      role: c.role,
      email: c.email,
      phone: c.phone,
      isPrimary: c.isPrimary,
      isFormerHost: c.isFormerHost,
      hostName: hostName.get(c.hostId) ?? null,
    });

    const result = [];
    for (const location of locations) {
      const matchingHostIds = new Set(
        hostRows.filter((h) => locationMatchesHostName(location, h.name)).map((h) => h.id)
      );
      const pickedContactIds = pickedRows
        .filter((r) => r.location === location)
        .map((r) => r.hostContactId);
      const candidates = contactRows
        .filter(
          (c) =>
            (matchingHostIds.has(c.hostId) && !c.isFormerHost) || pickedContactIds.includes(c.id)
        )
        .map(toContactOption);

      const resolved = await getReminderContacts(location);
      const recipients = [];
      for (const contact of resolved.contacts) {
        const matches = usersMatchingContact(users, contact);
        const appUsers = [];
        for (const u of matches) {
          const reason = await blockerOf(u);
          appUsers.push({ id: u.id, name: userName(u), willText: reason === null, reason });
        }
        recipients.push({
          ...contact,
          appUsers,
          willText: appUsers.some((u) => u.willText),
          textReason:
            appUsers.length === 0
              ? 'No app account with this email or text number'
              : appUsers.find((u) => u.willText)
                ? null
                : appUsers[0].reason,
        });
      }

      result.push({
        location,
        source: resolved.source,
        error: resolved.error ?? null,
        recipients,
        pickedContactIds,
        candidates,
      });
    }

    res.json({
      locations: result,
      // For picking someone listed under a different host record
      allContacts: contactRows.filter((c) => !c.isFormerHost).map(toContactOption),
    });
  } catch (error) {
    logger.error('Failed to load collection reminder contacts', error);
    res.status(500).json({ error: 'Failed to load collection reminder contacts' });
  }
});

const putLocationSchema = z.object({
  location: z.string().min(1),
  hostContactIds: z.array(z.number().int().positive()).max(50),
});

router.put('/locations', async (req, res) => {
  const parsed = putLocationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid payload', details: parsed.error.errors });
  }
  const { location } = parsed.data;
  const hostContactIds = Array.from(new Set(parsed.data.hostContactIds));

  try {
    const locations = await getExpectedHostLocations();
    if (!locations.includes(location)) {
      return res.status(400).json({ error: `Unknown location: ${location}` });
    }
    if (hostContactIds.length > 0) {
      const found = await db
        .select({ id: hostContacts.id })
        .from(hostContacts)
        .where(inArray(hostContacts.id, hostContactIds));
      if (found.length !== hostContactIds.length) {
        return res.status(400).json({ error: 'One or more host contacts no longer exist' });
      }
    }

    // Replace the location's picks. An empty list goes back to the defaults.
    await db
      .delete(collectionReminderRecipients)
      .where(eq(collectionReminderRecipients.location, location));
    if (hostContactIds.length > 0) {
      const me = req.user;
      const createdByName = me
        ? [me.firstName, me.lastName].filter(Boolean).join(' ') || me.email || null
        : null;
      await db.insert(collectionReminderRecipients).values(
        hostContactIds.map((hostContactId) => ({
          location,
          hostContactId,
          createdById: me?.id ?? null,
          createdByName,
        }))
      );
    }

    logger.info(
      `Collection reminder contacts for ${location} set to [${hostContactIds.join(', ')}] by ${req.user?.email}`
    );
    res.json({ success: true });
  } catch (error) {
    logger.error('Failed to save collection reminder contacts', error);
    res.status(500).json({ error: 'Failed to save collection reminder contacts' });
  }
});

router.get('/users/:userId', async (req, res) => {
  try {
    const user = await storage.getUser(req.params.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });

    const consent = getUserMetadata(user).smsConsent ?? null;
    const campaignTypes = Array.isArray(consent?.campaignTypes)
      ? consent!.campaignTypes
      : consent?.campaignType
        ? [consent.campaignType]
        : [];

    const alerts = await Promise.all(
      ALERT_CATALOG.filter((def) => def.availableChannels.includes('sms')).map(async (def) => {
        const prefs = await getEffectivePrefs(user.id, def.type);
        return {
          type: def.type,
          name: def.name,
          description: def.description,
          implemented: def.implemented,
          availableChannels: def.availableChannels,
          smsEnabled: prefs.smsEnabled,
          emailEnabled: prefs.emailEnabled,
        };
      })
    );

    const blocker = await textBlockerFor(user);
    const reminderLocations = [];
    for (const location of await getExpectedHostLocations()) {
      const resolved = await getReminderContacts(location);
      if (resolved.contacts.some((c) => usersMatchingContact([user], c).length > 0)) {
        reminderLocations.push({ location, source: resolved.source });
      }
    }

    res.json({
      user: { id: user.id, name: userName(user), email: user.email, isActive: user.isActive },
      sms: {
        signedUp: !!(consent?.enabled && consent.phoneNumber),
        status: consent?.status ?? null,
        phone: consent?.displayPhone || consent?.phoneNumber || null,
        campaignTypes,
      },
      alerts,
      collectionReminders: {
        locations: reminderLocations,
        // Why they wouldn't get a text even for those locations; null = they would
        textBlocker: blocker,
      },
    });
  } catch (error) {
    logger.error('Failed to load user text settings', error);
    res.status(500).json({ error: 'Failed to load user text settings' });
  }
});

const putAlertSchema = z.object({
  type: z.string().refine(isAlertType, { message: 'Unknown alert type' }),
  emailEnabled: z.boolean().optional(),
  smsEnabled: z.boolean().optional(),
});

router.put('/users/:userId/alerts', async (req, res) => {
  const parsed = putAlertSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid payload', details: parsed.error.errors });
  }
  try {
    const user = await storage.getUser(req.params.userId);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const { type, ...updates } = parsed.data;
    const prefs = await upsertPrefs(user.id, type as AlertType, updates);
    logger.info(
      `Alert ${type} for user ${user.id} set to ${JSON.stringify(updates)} by ${req.user?.email}`
    );
    res.json({ success: true, prefs });
  } catch (error) {
    logger.error('Failed to update user alert setting', error);
    res.status(500).json({ error: 'Failed to update alert setting' });
  }
});

export default router;
