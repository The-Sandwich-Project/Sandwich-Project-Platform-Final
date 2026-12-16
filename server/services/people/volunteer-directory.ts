/**
 * Volunteers directory built from `people` + `volunteer_profiles`
 * (people/places rebuild, step 7c-1). Status, email list, location and sheet
 * notes come from the volunteer sheet (edit them there); name, email and phone
 * are edited on the People admin page; experience and training are app-owned
 * and edited here.
 */
import { sqlClient } from '../../db';
import { DEFAULT_VOLUNTEER_SHEET_ID } from './volunteer-sheet-sync';

export interface DirectoryVolunteer {
  id: number;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  isVolunteer: boolean;
  isDriver: boolean;
  isHost: boolean;
  availabilityStatus: 'active' | 'temporarily_unavailable' | 'inactive' | null;
  onRecruitmentList: boolean | null;
  getsRecruitmentEmails: boolean;
  location: string | null;
  experienceLevel: string | null;
  trainingCompleted: boolean | null;
  onSheet: boolean;
  sheetNotes: string | null;
  notes: string | null;
}

/**
 * Everyone who is a volunteer now, plus anyone with volunteer details (so an
 * Inactive volunteer from the sheet still shows under "Inactive").
 * Recruitment emails go to people on the list AND active (docs/data-model.md).
 */
export async function listDirectoryVolunteers(opts: { includeNotes: boolean }): Promise<DirectoryVolunteer[]> {
  const rows = await sqlClient(
    `SELECT p.id, p.first_name, p.last_name, p.email, p.phone, p.is_volunteer, p.is_driver, p.is_host, p.notes,
            v.availability_status, v.on_recruitment_list, v.location, v.experience_level,
            v.training_completed, v.on_sheet, v.sheet_notes
       FROM people p
       LEFT JOIN volunteer_profiles v ON v.person_id = p.id
      WHERE p.is_active AND (p.is_volunteer OR v.id IS NOT NULL)
      ORDER BY lower(p.last_name), lower(p.first_name)`,
    []
  );
  return rows.map((r: any) => ({
    id: r.id,
    firstName: r.first_name,
    lastName: r.last_name,
    email: r.email,
    phone: r.phone,
    isVolunteer: r.is_volunteer,
    isDriver: r.is_driver,
    isHost: r.is_host,
    availabilityStatus: r.availability_status ?? null,
    onRecruitmentList: r.on_recruitment_list ?? null,
    getsRecruitmentEmails: r.is_volunteer && r.on_recruitment_list === true && r.availability_status === 'active',
    location: r.location ?? null,
    experienceLevel: r.experience_level ?? null,
    trainingCompleted: r.training_completed ?? null,
    onSheet: r.on_sheet === true,
    sheetNotes: opts.includeNotes ? r.sheet_notes ?? null : null,
    notes: opts.includeNotes ? r.notes ?? null : null,
  }));
}

export const volunteerSheetUrl = () =>
  `https://docs.google.com/spreadsheets/d/${process.env.VOLUNTEER_SHEET_ID || DEFAULT_VOLUNTEER_SHEET_ID}/edit`;

export class VolunteerDirectoryError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface VolunteerAppFieldsEdit {
  experienceLevel?: 'new' | 'experienced';
  trainingCompleted?: boolean;
}

/**
 * Change the app-owned volunteer fields (experience, training). The sheet
 * owns everything else on volunteer_profiles, and the sync creates the row,
 * so a volunteer who isn't on the sheet yet has nothing to edit here.
 */
export async function updateVolunteerAppFields(personId: number, edit: VolunteerAppFieldsEdit) {
  const [before] = await sqlClient(
    `SELECT id, experience_level, training_completed FROM volunteer_profiles WHERE person_id = $1`,
    [personId]
  );
  if (!before) {
    throw new VolunteerDirectoryError(
      "This person has no volunteer details yet. They're added when they appear on the volunteer sheet.",
      404
    );
  }
  const [after] = await sqlClient(
    `UPDATE volunteer_profiles
        SET experience_level = COALESCE($2, experience_level),
            training_completed = COALESCE($3, training_completed),
            updated_at = now()
      WHERE person_id = $1
  RETURNING id, experience_level, training_completed`,
    [personId, edit.experienceLevel ?? null, edit.trainingCompleted ?? null]
  );
  return { before, after };
}
