import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, MessageSquareOff, Pencil, Users } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { apiRequest, queryClient } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';

interface ContactOption {
  id: number;
  name: string;
  role: string;
  email: string | null;
  phone: string | null;
  isPrimary: boolean;
  isFormerHost: boolean;
  hostName: string | null;
}

interface Recipient {
  name: string;
  email: string | null;
  phone: string | null;
  hostContactId?: number | null;
  willText: boolean;
  textReason: string | null;
  appUsers: Array<{ id: string; name: string; willText: boolean; reason: string | null }>;
}

interface LocationRow {
  location: string;
  source: 'picked' | 'default';
  error: string | null;
  recipients: Recipient[];
  pickedContactIds: number[];
  candidates: ContactOption[];
}

interface LocationsResponse {
  locations: LocationRow[];
  allContacts: ContactOption[];
}

const QUERY_KEY = ['/api/collection-reminders/locations'];

/**
 * Who each host location's weekly "numbers haven't been submitted" reminder
 * goes to, by email and by text, with a way to pick the contacts. Shows,
 * per person, whether they'd actually get a text and why not.
 */
export function CollectionReminderContacts() {
  const { data, isLoading, error } = useQuery<LocationsResponse>({ queryKey: QUERY_KEY });

  if (isLoading) return <Skeleton className="h-64 w-full" />;
  if (error || !data) {
    return (
      <p className="text-sm text-red-700">
        Couldn't load collection reminder contacts. You need permission to edit users to see
        this.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-600">
        The reminder email and text for a location go only to the people listed here. A text
        also needs them to have an app account with the same email or text number, and to be
        signed up for Collection Reminders texts.
      </p>
      {data.locations.map((row) => (
        <LocationCard key={row.location} row={row} allContacts={data.allContacts} />
      ))}
    </div>
  );
}

function LocationCard({ row, allContacts }: { row: LocationRow; allContacts: ContactOption[] }) {
  const { toast } = useToast();
  const [editing, setEditing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState<number[]>([]);

  const save = useMutation({
    mutationFn: (hostContactIds: number[]) =>
      apiRequest('PUT', '/api/collection-reminders/locations', {
        location: row.location,
        hostContactIds,
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({
        predicate: (q) => String(q.queryKey[0]).startsWith('/api/collection-reminders'),
      });
      setEditing(false);
      toast({ title: `Saved reminder contacts for ${row.location}` });
    },
    onError: (err: Error) => {
      toast({ title: "Couldn't save", description: err.message, variant: 'destructive' });
    },
  });

  const startEditing = () => {
    const current =
      row.pickedContactIds.length > 0
        ? row.pickedContactIds
        : row.recipients.map((r) => r.hostContactId).filter((id): id is number => !!id);
    setSelected(current);
    setShowAll(false);
    setEditing(true);
  };

  const options = showAll
    ? [
        ...row.candidates,
        ...allContacts.filter((c) => !row.candidates.some((rc) => rc.id === c.id)),
      ]
    : row.candidates;

  const toggle = (id: number) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  return (
    <div className="rounded-lg border bg-white p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-semibold text-slate-900">{row.location}</p>
          <p className="text-sm text-gray-600">
            {row.source === 'picked' ? 'Picked by an admin' : 'Built-in default'}
          </p>
        </div>
        {!editing && (
          <Button variant="outline" size="sm" onClick={startEditing}>
            <Pencil className="h-4 w-4 mr-1.5" />
            Change
          </Button>
        )}
      </div>

      {!editing && (
        <div className="mt-3 space-y-2">
          {row.recipients.length === 0 && (
            <p className="flex items-start gap-2 text-sm text-amber-800">
              <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
              No one gets this location's reminder{row.error ? `: ${row.error}` : '.'}
            </p>
          )}
          {row.recipients.map((r) => (
            <div key={`${r.hostContactId ?? r.email}`} className="text-sm">
              <p className="font-medium text-slate-900">{r.name}</p>
              <p className="text-gray-600">{[r.email, r.phone].filter(Boolean).join(' · ')}</p>
              {r.willText ? (
                <p className="flex items-center gap-1.5 text-green-800">
                  <CheckCircle2 className="h-4 w-4" />
                  Gets the text ({r.appUsers.filter((u) => u.willText).map((u) => u.name).join(', ')})
                </p>
              ) : (
                <p className="flex items-center gap-1.5 text-amber-800">
                  <MessageSquareOff className="h-4 w-4" />
                  Email only. No text: {r.textReason}
                </p>
              )}
            </div>
          ))}
        </div>
      )}

      {editing && (
        <div className="mt-3 space-y-3">
          {options.length === 0 ? (
            <p className="text-sm text-gray-600">
              No host contacts match this location. Show contacts from other hosts, or add
              the person in Host Management first.
            </p>
          ) : (
            <div className="max-h-72 overflow-y-auto divide-y rounded-md border">
              {options.map((c) => (
                <label
                  key={c.id}
                  className="flex cursor-pointer items-start gap-3 p-2.5 hover:bg-slate-50"
                >
                  <Checkbox
                    checked={selected.includes(c.id)}
                    onCheckedChange={() => toggle(c.id)}
                    className="mt-0.5"
                  />
                  <span className="min-w-0 text-sm">
                    <span className="font-medium text-slate-900">{c.name}</span>
                    {c.isPrimary && <span className="text-gray-600"> · primary</span>}
                    {c.isFormerHost && <span className="text-amber-800"> · former host</span>}
                    <span className="block text-gray-600">
                      {[c.hostName, c.role, c.email, c.phone].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
              <Users className="h-4 w-4 mr-1.5" />
              {showAll ? 'Only this location’s hosts' : 'Show contacts from other hosts'}
            </Button>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => setEditing(false)}>
                Cancel
              </Button>
              {row.source === 'picked' && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={save.isPending}
                  onClick={() => save.mutate([])}
                >
                  Use default
                </Button>
              )}
              <Button
                size="sm"
                disabled={save.isPending || selected.length === 0}
                onClick={() => save.mutate(selected)}
              >
                {save.isPending ? 'Saving…' : 'Save'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
