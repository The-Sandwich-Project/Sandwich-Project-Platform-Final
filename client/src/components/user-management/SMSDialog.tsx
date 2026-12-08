import { useState, useEffect, useRef } from 'react';
import { useMutation } from '@tanstack/react-query';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Phone, Home, Calendar, MessageSquareText } from 'lucide-react';
import type { User } from '@/types/user';
import { apiRequest, queryClient } from '@/lib/queryClient';
import { useToast } from '@/hooks/use-toast';
import { UserTextSettingsPanel } from './UserTextSettingsPanel';

type CampaignType = 'hosts' | 'events';

interface SMSDialogProps {
  user: User | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onUpdateSMS: (userId: string, phoneNumber: string, enabled: boolean, campaignTypes?: CampaignType[]) => void;
  isPending?: boolean;
}

export function SMSDialog({
  user,
  open,
  onOpenChange,
  onUpdateSMS,
  isPending = false,
}: SMSDialogProps) {
  const [phoneNumber, setPhoneNumber] = useState('');
  const [campaignTypes, setCampaignTypes] = useState<CampaignType[]>(['hosts']);
  const [verificationCode, setVerificationCode] = useState('');
  // The `user` prop is a snapshot taken when the dialog opened, so track
  // changes made here (code sent / confirmed) locally until it's reopened.
  const [localStatus, setLocalStatus] = useState<'pending_confirmation' | 'confirmed' | null>(null);
  const { toast } = useToast();

  useEffect(() => {
    setVerificationCode('');
    setLocalStatus(null);
    if (user) {
      setPhoneNumber(
        user.metadata?.smsConsent?.displayPhone || user.metadata?.smsConsent?.phoneNumber || ''
      );
      const existingTypes = user.metadata?.smsConsent?.campaignTypes;
      const existingType = user.metadata?.smsConsent?.campaignType;
      
      if (existingTypes && Array.isArray(existingTypes)) {
        setCampaignTypes(existingTypes);
      } else if (existingType) {
        setCampaignTypes([existingType]);
      } else {
        setCampaignTypes(['hosts']);
      }
    }
  }, [user]);

  const toggleCampaignType = (type: CampaignType) => {
    setCampaignTypes(prev => {
      if (prev.includes(type)) {
        return prev.filter(t => t !== type);
      } else {
        return [...prev, type];
      }
    });
  };

  const handleEnable = () => {
    if (user && phoneNumber && campaignTypes.length > 0) {
      onUpdateSMS(user.id, phoneNumber, true, campaignTypes);
    }
  };

  const handleDisable = () => {
    if (user) {
      onUpdateSMS(user.id, '', false, campaignTypes);
    }
  };

  // The Text Settings panel reads its own query, so refresh it as well
  const refreshSmsQueries = () => {
    queryClient.invalidateQueries({ queryKey: ['/api/users'] });
    queryClient.invalidateQueries({
      predicate: (q) => String(q.queryKey[0]).startsWith('/api/collection-reminders'),
    });
  };

  const handleClose = () => {
    setPhoneNumber('');
    onOpenChange(false);
  };

  const sendCodeMutation = useMutation({
    mutationFn: () =>
      apiRequest('POST', `/api/users/${user!.id}/sms-send-code`, {
        phoneNumber,
        campaignTypes,
      }),
    onSuccess: () => {
      setLocalStatus('pending_confirmation');
      setVerificationCode('');
      refreshSmsQueries();
      toast({
        title: 'Code sent',
        description: `Texted a verification code to ${phoneNumber}. Ask them to read it back to you (it expires in 10 minutes).`,
      });
    },
    onError: (error: Error) => {
      toast({
        title: "Couldn't send the code",
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  // isPending only updates on the next render, so a ref blocks a second
  // confirm (e.g. Enter pressed twice) before it can be sent.
  const confirmInFlight = useRef(false);
  const confirmCodeMutation = useMutation({
    mutationFn: () =>
      apiRequest('POST', `/api/users/${user!.id}/sms-confirm-code`, {
        verificationCode: verificationCode.trim(),
      }),
    onSettled: () => {
      confirmInFlight.current = false;
    },
    onSuccess: () => {
      setLocalStatus('confirmed');
      setVerificationCode('');
      refreshSmsQueries();
      toast({
        title: 'SMS confirmed',
        description: `${user?.firstName || 'They'} will now get texts. A welcome text is on its way.`,
      });
      // Close so the "Enable SMS" save below (built from the snapshot taken
      // when the dialog opened) can't overwrite the consent just recorded.
      onOpenChange(false);
    },
    onError: (error: Error) => {
      toast({
        title: "Couldn't confirm the code",
        description: error.message,
        variant: 'destructive',
      });
    },
  });

  const submitCode = () => {
    if (confirmInFlight.current || !verificationCode.trim()) return;
    confirmInFlight.current = true;
    confirmCodeMutation.mutate();
  };

  const savedStatus = user?.metadata?.smsConsent?.status;
  const effectiveStatus = localStatus || savedStatus;
  const awaitingCode = effectiveStatus === 'pending_confirmation';

  const getCampaignDisplay = () => {
    const existingTypes = user?.metadata?.smsConsent?.campaignTypes;
    const existingType = user?.metadata?.smsConsent?.campaignType;
    
    if (existingTypes && Array.isArray(existingTypes) && existingTypes.length > 0) {
      const labels = existingTypes.map(t => t === 'hosts' ? 'Collection Reminders' : 'Event Notifications');
      return labels.join(' & ');
    } else if (existingType) {
      return existingType === 'hosts' ? 'Collection Reminders' : 'Event Notifications';
    }
    return 'Not set';
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Manage SMS Notifications for {user?.firstName} {user?.lastName}
          </DialogTitle>
          <DialogDescription>
            Update SMS notification preferences for this user. Users can also
            manage their own preferences in their profile.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-6 py-4">
          <div className="space-y-4">
            <div className="flex items-center gap-3 p-3 bg-gray-50 rounded-lg">
              <Phone className="h-5 w-5 text-brand-primary" />
              <div>
                <p className="font-medium">Current Status</p>
                <p className="text-sm text-gray-600">
                  {(() => {
                    const smsConsent = user?.metadata?.smsConsent;
                    const status = localStatus || smsConsent?.status || (smsConsent?.enabled ? 'confirmed' : 'not_opted_in');

                    if (status === 'confirmed' && (smsConsent?.enabled || localStatus === 'confirmed')) {
                      return <span className="text-green-700">Confirmed - SMS enabled</span>;
                    } else if (status === 'pending_confirmation') {
                      return <span className="text-yellow-700">Pending confirmation</span>;
                    } else {
                      return <span className="text-gray-500">Not opted in to SMS notifications</span>;
                    }
                  })()}
                </p>
                {user?.metadata?.smsConsent?.phoneNumber && (
                  <p className="text-sm text-gray-500">
                    Phone:{' '}
                    {user.metadata.smsConsent.displayPhone ||
                      user.metadata.smsConsent.phoneNumber}
                  </p>
                )}
                {user?.metadata?.smsConsent?.confirmedAt && (
                  <p className="text-sm text-gray-400 mt-1">
                    Confirmed: {new Date(user.metadata.smsConsent.confirmedAt).toLocaleDateString()}
                  </p>
                )}
                {user?.metadata?.smsConsent?.confirmationMethod && (
                  <p className="text-sm text-gray-400">
                    Method:{' '}
                    {(() => {
                      const consent = user.metadata.smsConsent;
                      switch (consent.confirmationMethod) {
                        case 'admin_override':
                          return 'Admin override (no code)';
                        case 'admin_entered_code':
                          return `Verification code, entered by ${consent.confirmedByName || 'an admin'}`;
                        case 'sms_reply':
                          return 'Replied YES by text';
                        default:
                          return 'Verification code';
                      }
                    })()}
                  </p>
                )}
                {user?.metadata?.smsConsent?.enabled && (
                  <p className="text-sm text-gray-400">
                    Campaigns: {getCampaignDisplay()}
                  </p>
                )}
              </div>
            </div>

            <div>
              <Label htmlFor="sms-phone">Phone Number</Label>
              <Input
                id="sms-phone"
                type="tel"
                value={phoneNumber}
                onChange={(e) => setPhoneNumber(e.target.value)}
                placeholder="(555) 123-4567"
              />
              <p className="text-sm text-gray-500 mt-1">
                Required for SMS notifications. Include area code.
              </p>
            </div>

            <div className="space-y-3">
              <Label>Notification Types (select one or both)</Label>
              <div className="space-y-2">
                <div 
                  className={`flex items-center space-x-3 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer ${campaignTypes.includes('hosts') ? 'border-blue-300 bg-blue-50' : ''}`}
                  onClick={() => toggleCampaignType('hosts')}
                >
                  <Checkbox 
                    id="campaign-hosts" 
                    checked={campaignTypes.includes('hosts')}
                    onCheckedChange={() => toggleCampaignType('hosts')}
                  />
                  <Label htmlFor="campaign-hosts" className="flex items-center gap-2 cursor-pointer flex-1">
                    <Home className="h-4 w-4 text-blue-600" />
                    <div>
                      <p className="font-medium">Collection Reminders</p>
                      <p className="text-sm text-gray-500">Weekly reminders about sandwich collection submissions</p>
                    </div>
                  </Label>
                </div>
                <div 
                  className={`flex items-center space-x-3 p-3 border rounded-lg hover:bg-gray-50 cursor-pointer ${campaignTypes.includes('events') ? 'border-brand-light-blue/50 bg-brand-tint' : ''}`}
                  onClick={() => toggleCampaignType('events')}
                >
                  <Checkbox 
                    id="campaign-events" 
                    checked={campaignTypes.includes('events')}
                    onCheckedChange={() => toggleCampaignType('events')}
                  />
                  <Label htmlFor="campaign-events" className="flex items-center gap-2 cursor-pointer flex-1">
                    <Calendar className="h-4 w-4 text-brand-primary" />
                    <div>
                      <p className="font-medium">Event Notifications</p>
                      <p className="text-sm text-gray-500">Reminders about volunteer events and assignments</p>
                    </div>
                  </Label>
                </div>
              </div>
              {campaignTypes.length === 0 && (
                <p className="text-sm text-red-500">Please select at least one notification type</p>
              )}
            </div>
          </div>
        </div>
        {user && (
          <div className="space-y-3 p-3 border rounded-lg">
            <div className="flex items-center gap-2">
              <MessageSquareText className="h-5 w-5 text-brand-primary" />
              <p className="font-medium">Confirm by text code</p>
            </div>
            <p className="text-sm text-gray-600">
              Texts a code to the number above. They read it back to you and you
              enter it here, or they can reply YES to the text. This records real
              consent, unlike "Enable SMS" below.
            </p>
            <Button
              variant="outline"
              onClick={() => sendCodeMutation.mutate()}
              disabled={
                sendCodeMutation.isPending || !phoneNumber || campaignTypes.length === 0
              }
              data-testid="button-admin-sms-send-code"
            >
              {sendCodeMutation.isPending
                ? 'Sending...'
                : awaitingCode
                  ? 'Send a new code'
                  : 'Text them a code'}
            </Button>
            {awaitingCode && (
              <div className="space-y-2">
                <Label htmlFor="admin-sms-code">Code they read back to you</Label>
                <div className="flex gap-2">
                  <Input
                    id="admin-sms-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    value={verificationCode}
                    onChange={(e) => setVerificationCode(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        submitCode();
                      }
                    }}
                    placeholder="123456"
                    className="max-w-[10rem]"
                    data-testid="input-admin-sms-code"
                  />
                  <Button
                    onClick={submitCode}
                    disabled={confirmCodeMutation.isPending || !verificationCode.trim()}
                    data-testid="button-admin-sms-confirm-code"
                  >
                    {confirmCodeMutation.isPending ? 'Confirming...' : 'Confirm'}
                  </Button>
                </div>
              </div>
            )}
          </div>
        )}
        {user && <UserTextSettingsPanel userId={user.id} />}
        <div className="space-y-3">
          <p className="text-sm text-amber-600 bg-amber-50 p-2 rounded">
            Phone number and notification types are only saved when you click the button below.
          </p>
          <div className="flex justify-between">
            <div className="flex gap-2">
              <Button
                variant="outline"
                onClick={handleEnable}
                disabled={isPending || !phoneNumber || campaignTypes.length === 0}
                className="bg-green-50 hover:bg-green-100 border-green-200 text-green-700"
              >
                <Phone className="h-4 w-4 mr-2" />
                {isPending ? 'Saving...' : (user?.metadata?.smsConsent?.enabled ? 'Save Changes' : 'Enable SMS')}
              </Button>
              {user?.metadata?.smsConsent?.enabled && (
                <Button
                  variant="outline"
                  onClick={handleDisable}
                  disabled={isPending}
                  className="bg-red-50 hover:bg-red-100 border-red-200 text-red-700"
                >
                  {isPending ? 'Updating...' : 'Disable SMS'}
                </Button>
              )}
            </div>
            <Button variant="outline" onClick={handleClose}>
              Close
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
