import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, MapPin } from 'lucide-react';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest, queryClient } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';

interface AlertRow {
  type: string;
  name: string;
  description: string;
  implemented: boolean;
  smsEnabled: boolean;
  emailEnabled: boolean;
}

interface UserTextSettings {
  sms: { signedUp: boolean; status: string | null; phone: string | null; campaignTypes: string[] };
  alerts: AlertRow[];
  collectionReminders: {
    locations: Array<{ location: string; source: 'picked' | 'default' }>;
    textBlocker: string | null;
  };
}

/**
 * Admin view of one user's text reminders: which host locations' weekly
 * collection reminders they'd get, and an on/off switch per reminder type.
 * Switches save immediately.
 */
export function UserTextSettingsPanel({ userId }: { userId: string }) {
  const { toast } = useToast();
  const queryKey = [`/api/collection-reminders/users/${userId}`];
  const { data, isLoading, error } = useQuery<UserTextSettings>({ queryKey });

  const setAlert = useMutation({
    mutationFn: (vars: { type: string; smsEnabled: boolean }) =>
      apiRequest('PUT', `/api/collection-reminders/users/${userId}/alerts`, vars),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey });
      queryClient.invalidateQueries({ queryKey: ['/api/collection-reminders/locations'] });
    },
    onError: (err: Error) => {
      toast({ title: "Couldn't save", description: err.message, variant: 'destructive' });
    },
  });

  if (isLoading) return <Skeleton className="h-32 w-full" />;
  if (error || !data) {
    return (
      <p className="text-sm text-red-700">
        Couldn't load this person's text reminder settings.
      </p>
    );
  }

  const { locations, textBlocker } = data.collectionReminders;
  const alerts = data.alerts.filter((a) => a.implemented);

  return (
    <div className="space-y-4 border-t pt-4">
      <div>
        <p className="font-medium">Weekly collection reminder texts</p>
        {locations.length === 0 ? (
          <p className="text-sm text-gray-600 mt-1">
            Not a reminder contact for any host location, so they won't get
            "numbers haven't been submitted" texts. Pick location contacts under
            Collection reminder contacts.
          </p>
        ) : (
          <div className="mt-2 space-y-2">
            <div className="flex flex-wrap gap-2">
              {locations.map((l) => (
                <span
                  key={l.location}
                  className="inline-flex items-center gap-1 rounded-full bg-blue-50 border border-blue-200 px-2.5 py-1 text-sm text-blue-900"
                >
                  <MapPin className="h-3.5 w-3.5" />
                  {l.location}
                </span>
              ))}
            </div>
            {textBlocker ? (
              <p className="flex items-start gap-2 text-sm text-amber-800">
                <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                They're the reminder contact for these, but won't get a text: {textBlocker}.
              </p>
            ) : (
              <p className="flex items-start gap-2 text-sm text-green-800">
                <CheckCircle2 className="h-4 w-4 mt-0.5 shrink-0" />
                They'll get a text when someone sends these locations' reminders.
              </p>
            )}
          </div>
        )}
      </div>

      <div>
        <p className="font-medium">Text reminders by type</p>
        <p className="text-sm text-gray-600">
          Saved as soon as you switch.{' '}
          {!data.sms.signedUp &&
            "They aren't signed up for texts, so none of these send until they are."}
        </p>
        <div className="mt-2 divide-y rounded-lg border">
          {alerts.map((alert) => (
            <div key={alert.type} className="flex items-center justify-between gap-3 p-3">
              <div className="min-w-0">
                <Label htmlFor={`alert-sms-${alert.type}`} className="font-medium">
                  {alert.name}
                </Label>
                <p className="text-sm text-gray-600">{alert.description}</p>
              </div>
              <Switch
                id={`alert-sms-${alert.type}`}
                checked={alert.smsEnabled}
                disabled={setAlert.isPending}
                onCheckedChange={(checked) =>
                  setAlert.mutate({ type: alert.type, smsEnabled: checked })
                }
                aria-label={`${alert.name} texts`}
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
