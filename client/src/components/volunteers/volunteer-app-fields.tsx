/**
 * Experience and training: the two volunteer fields the app owns (the sheet
 * owns status, email list, location and sheet notes). Used in the Volunteers
 * directory and in the People page's person panel.
 */
import { useMutation } from '@tanstack/react-query';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useToast } from '@/hooks/use-toast';
import { apiRequest, queryClient } from '@/lib/queryClient';

export const VOLUNTEER_DIRECTORY_API = '/api/volunteer-directory';

type Edit = { experienceLevel?: 'new' | 'experienced'; trainingCompleted?: boolean };

export function VolunteerAppFieldsEditor({
  personId,
  name,
  experienceLevel,
  trainingCompleted,
  compact = false,
}: {
  personId: number;
  name: string;
  experienceLevel: string | null;
  trainingCompleted: boolean | null;
  compact?: boolean;
}) {
  const { toast } = useToast();
  const save = useMutation({
    mutationFn: (edit: Edit) => apiRequest('PATCH', `${VOLUNTEER_DIRECTORY_API}/${personId}`, edit),
    // Returning the refetch keeps the controls disabled until the saved values
    // are on screen, so a quick second click toggles back instead of resending.
    onSuccess: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: [VOLUNTEER_DIRECTORY_API] }),
        queryClient.invalidateQueries({ queryKey: [`/api/people-admin/${personId}`] }),
      ]),
    onError: (e: Error) => toast({ title: "Couldn't save", description: e.message, variant: 'destructive' }),
  });

  return (
    <div className={compact ? 'flex flex-col gap-1.5' : 'flex flex-wrap items-center gap-3'}>
      <Select
        value={experienceLevel === 'experienced' ? 'experienced' : 'new'}
        disabled={save.isPending}
        onValueChange={(v) => save.mutate({ experienceLevel: v as 'new' | 'experienced' })}
      >
        <SelectTrigger className={compact ? 'h-8 w-36' : 'w-40'} aria-label={`Experience: ${name}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="new">New</SelectItem>
          <SelectItem value="experienced">Experienced</SelectItem>
        </SelectContent>
      </Select>
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          checked={!!trainingCompleted}
          disabled={save.isPending}
          onCheckedChange={(v) => save.mutate({ trainingCompleted: v === true })}
        />
        Trained
      </label>
    </div>
  );
}
