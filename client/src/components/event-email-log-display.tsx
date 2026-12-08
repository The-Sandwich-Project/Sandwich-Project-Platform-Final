import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  Mail,
  ChevronDown,
  ChevronRight,
  Clock,
  User,
  Loader2,
} from 'lucide-react';
import { apiRequest } from '@/lib/queryClient';

interface EmailLogEntry {
  id: number;
  eventId: number;
  sentAt: string;
  sentBy: string;
  recipientEmail: string;
  subject: string;
  body: string;
  templateType: string | null;
  senderName: string;
  senderEmail: string | null;
}

interface EventEmailLogDisplayProps {
  eventId: number;
  compact?: boolean; // For card view vs. full detail view
}

export default function EventEmailLogDisplay({ eventId, compact = false }: EventEmailLogDisplayProps) {
  const [dataRequested, setDataRequested] = useState(false); // Controls lazy-load fetch trigger
  const [listExpanded, setListExpanded] = useState(false); // Controls multi-email collapsible list
  const [expandedLogId, setExpandedLogId] = useState<number | null>(null);

  // Lazy-load: only fetch email logs when the user requests it (or in full/non-compact view)
  const shouldFetch = !compact || dataRequested;

  const { data: logs, isLoading } = useQuery<EmailLogEntry[]>({
    queryKey: [`/api/events/${eventId}/email-logs`],
    queryFn: async () => {
      const data = await apiRequest('GET', `/api/events/${eventId}/email-logs`);
      return data;
    },
    enabled: shouldFetch,
  });

  // In compact mode, show a lightweight toggle before data is fetched
  if (compact && !dataRequested && !logs) {
    return (
      <button
        className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
        onClick={() => setDataRequested(true)}
      >
        <Mail className="w-3 h-3" />
        <ChevronRight className="w-3 h-3" />
        View email history
      </button>
    );
  }

  if (isLoading) {
    return (
      <div className="flex items-center gap-1 text-sm text-muted-foreground">
        <Loader2 className="w-3 h-3 animate-spin" />
        Loading email history...
      </div>
    );
  }

  if (!logs || logs.length === 0) {
    if (compact && dataRequested) {
      return (
        <div className="flex items-center gap-1 text-sm text-muted-foreground">
          <Mail className="w-3 h-3" />
          No emails sent yet
        </div>
      );
    }
    return null;
  }

  const mostRecentLog = logs[0]; // Most recent (sorted desc)
  const hasMultiple = logs.length > 1;

  // Compact badge for card views
  if (compact) {
    return (
      <div className="space-y-1">
        {/* Most recent email badge */}
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
          <Mail className="w-3 h-3 text-green-600" />
          <span>
            {hasMultiple ? 'Last' : 'Email'} sent{' '}
            {new Date(mostRecentLog.sentAt).toLocaleDateString()}{' '}
            {new Date(mostRecentLog.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            {' by '}
            {mostRecentLog.senderName}
          </span>
          {mostRecentLog.templateType && (
            <Badge variant="outline" className="text-sm px-1 py-0">
              {mostRecentLog.templateType === 'new_org' ? 'New' : 'Returning'}
            </Badge>
          )}
        </div>

        {/* Expandable log list if multiple */}
        {hasMultiple && (
          <Collapsible open={listExpanded} onOpenChange={setListExpanded}>
            <CollapsibleTrigger asChild>
              <button className="flex items-center gap-1 text-sm text-primary hover:underline">
                {listExpanded ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronRight className="w-3 h-3" />
                )}
                View {logs.length} sent email{logs.length !== 1 ? 's' : ''}
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="mt-1 space-y-1 pl-4 border-l-2 border-muted">
                {logs.map((log) => (
                  <div key={log.id} className="text-sm text-muted-foreground">
                    <div className="flex items-center gap-1">
                      <Clock className="w-2.5 h-2.5" />
                      <span>
                        {new Date(log.sentAt).toLocaleDateString()}{' '}
                        {new Date(log.sentAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                      </span>
                      <span>—</span>
                      <span className="font-medium">{log.subject}</span>
                    </div>
                    <div className="flex items-center gap-1 pl-3.5">
                      <User className="w-2.5 h-2.5" />
                      <span>by {log.senderName} to {log.recipientEmail}</span>
                    </div>
                  </div>
                ))}
              </div>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    );
  }

  // Full detail view
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium flex items-center gap-1.5">
        <Mail className="w-4 h-4" />
        Email History ({logs.length})
      </h4>
      <div className="space-y-2">
        {logs.map((log) => (
          <div
            key={log.id}
            className="border rounded-md p-2 text-sm"
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="font-medium">{log.subject}</span>
                {log.templateType && (
                  <Badge variant="outline" className="text-sm px-1 py-0">
                    {log.templateType === 'new_org' ? 'New Org' : 'Returning'}
                  </Badge>
                )}
              </div>
              <button
                onClick={() => setExpandedLogId(expandedLogId === log.id ? null : log.id)}
                className="text-sm text-primary hover:underline"
              >
                {expandedLogId === log.id ? 'Hide' : 'View'}
              </button>
            </div>
            <div className="text-sm text-muted-foreground mt-0.5">
              Sent {new Date(log.sentAt).toLocaleString()} by {log.senderName} to {log.recipientEmail}
            </div>
            {expandedLogId === log.id && (
              <div className="mt-2 p-2 bg-muted rounded text-sm whitespace-pre-wrap max-h-[200px] overflow-y-auto">
                {log.body}
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
