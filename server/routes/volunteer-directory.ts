/**
 * /api/volunteer-directory: the Volunteers directory from `people`
 * (people/places rebuild, step 7c-1).
 *   GET /           the list (VOLUNTEERS_VIEW); notes only for the roles that
 *                   can see volunteer notes today (see server/routes/volunteers.ts)
 *   PATCH /:personId  the app-owned fields, experience and training
 *                   (VOLUNTEERS_EDIT). The sheet owns status, email list,
 *                   location and sheet notes; the People page owns contact details.
 */
import { Router } from 'express';
import { z } from 'zod';
import { requirePermission } from '../middleware/auth';
import { PERMISSIONS } from '@shared/auth-utils';
import { hasPermission } from '@shared/unified-auth-utils';
import { logger } from '../utils/production-safe-logger';
import { AuditLogger } from '../audit-logger';
import {
  listDirectoryVolunteers,
  updateVolunteerAppFields,
  volunteerSheetUrl,
  VolunteerDirectoryError,
} from '../services/people/volunteer-directory';

const NOTES_ROLES = new Set(['super_admin', 'admin', 'admin_coordinator', 'admin_viewer']);

const editSchema = z
  .object({
    experienceLevel: z.enum(['new', 'experienced']).optional(),
    trainingCompleted: z.boolean().optional(),
  })
  .strict()
  .refine((e) => e.experienceLevel !== undefined || e.trainingCompleted !== undefined, {
    message: 'Nothing to change',
  });

export function createVolunteerDirectoryRouter() {
  const router = Router();

  router.get('/', requirePermission(PERMISSIONS.VOLUNTEERS_VIEW), async (req: any, res) => {
    try {
      const role = (req.user ?? req.session?.user)?.role;
      const volunteers = await listDirectoryVolunteers({ includeNotes: !!role && NOTES_ROLES.has(role) });
      res.json({ volunteers, sheetUrl: volunteerSheetUrl() });
    } catch (error) {
      logger.error('Volunteer directory error:', error);
      res.status(500).json({ error: 'Something went wrong' });
    }
  });

  router.patch('/:personId', requirePermission(PERMISSIONS.VOLUNTEERS_EDIT), async (req: any, res) => {
    try {
      // requirePermission lets every admin through; the page uses the stricter
      // shared check (explicit permissions), so match it here: an admin whose
      // permissions don't include VOLUNTEERS_EDIT sees read-only controls and
      // can't edit by calling the API directly either.
      if (!hasPermission(req.user ?? req.session?.user, PERMISSIONS.VOLUNTEERS_EDIT)) {
        return res.status(403).json({ message: 'Permission denied', code: 'PERMISSION_DENIED' });
      }
      const personId = Number(req.params.personId);
      if (!Number.isInteger(personId) || personId <= 0) {
        return res.status(400).json({ error: 'Invalid id' });
      }
      const edit = editSchema.parse(req.body ?? {});
      const { before, after } = await updateVolunteerAppFields(personId, edit);
      const user = req.user ?? req.session?.user;
      await AuditLogger.logUpdate('volunteer_profiles', String(after.id), before, after, {
        userId: user?.id,
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
        sessionId: req.sessionID,
      });
      res.json({
        experienceLevel: after.experience_level,
        trainingCompleted: after.training_completed,
      });
    } catch (error) {
      if (error instanceof z.ZodError) {
        res.status(400).json({ error: 'Invalid input', details: error.flatten() });
      } else if (error instanceof VolunteerDirectoryError) {
        res.status(error.status).json({ error: error.message });
      } else {
        logger.error('Volunteer directory edit error:', error);
        res.status(500).json({ error: 'Something went wrong' });
      }
    }
  });

  return router;
}
