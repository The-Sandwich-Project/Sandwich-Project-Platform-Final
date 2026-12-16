import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = jest.fn(async (..._args: any[]) => ({ success: true }));
const invalidateQueries = jest.fn();
jest.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: any[]) => apiRequest(...args),
  queryClient: { invalidateQueries: (...args: any[]) => invalidateQueries(...args) },
}));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
// The per-user text settings panel fetches its own data; not under test here.
jest.mock('../UserTextSettingsPanel', () => ({ UserTextSettingsPanel: () => null }));

import { SMSDialog } from '../SMSDialog';

function renderDialog(
  smsConsent?: Record<string, unknown>,
  onOpenChange: (open: boolean) => void = () => {}
) {
  const user: any = {
    id: 'u1',
    firstName: 'Tess',
    lastName: 'Host',
    email: 't@example.org',
    metadata: smsConsent ? { smsConsent } : {},
  };
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <SMSDialog user={user} open onOpenChange={onOpenChange} onUpdateSMS={() => {}} />
    </QueryClientProvider>
  );
}

describe('Manage SMS: confirm by text code', () => {
  beforeEach(() => {
    apiRequest.mockClear();
    invalidateQueries.mockClear();
  });

  it('texts a code for the user, then shows the box to enter it and confirms', async () => {
    renderDialog();
    expect(screen.queryByTestId('input-admin-sms-code')).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Phone Number'), {
      target: { value: '(404) 555-0100' },
    });
    fireEvent.click(screen.getByTestId('button-admin-sms-send-code'));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('POST', '/api/users/u1/sms-send-code', {
        phoneNumber: '(404) 555-0100',
        campaignTypes: ['hosts'],
      })
    );

    const codeInput = await screen.findByTestId('input-admin-sms-code');
    expect(screen.getByText('Pending confirmation')).toBeInTheDocument();
    fireEvent.change(codeInput, { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('button-admin-sms-confirm-code'));

    await waitFor(() =>
      expect(apiRequest).toHaveBeenCalledWith('POST', '/api/users/u1/sms-confirm-code', {
        verificationCode: '123456',
      })
    );
    expect(await screen.findByText('Confirmed - SMS enabled')).toBeInTheDocument();
  });

  it('shows the code box straight away for a user already waiting on a code', () => {
    renderDialog({
      status: 'pending_confirmation',
      phoneNumber: '+14045550100',
      displayPhone: '(404) 555-0100',
      enabled: false,
    });
    expect(screen.getByTestId('input-admin-sms-code')).toBeInTheDocument();
    expect(screen.getByTestId('button-admin-sms-send-code')).toHaveTextContent('Send a new code');
  });

  it('labels who entered the code', () => {
    renderDialog({
      status: 'confirmed',
      enabled: true,
      phoneNumber: '+14045550100',
      confirmationMethod: 'admin_entered_code',
      confirmedByName: 'Ada Admin',
    });
    expect(screen.getByText(/Verification code, entered by Ada Admin/)).toBeInTheDocument();
  });

  it('closes after confirming, so the old "Enable SMS" save cannot overwrite the consent', async () => {
    const onOpenChange = jest.fn();
    renderDialog(
      { status: 'pending_confirmation', phoneNumber: '+14045550100', enabled: false },
      onOpenChange
    );
    fireEvent.change(screen.getByTestId('input-admin-sms-code'), { target: { value: '123456' } });
    fireEvent.click(screen.getByTestId('button-admin-sms-confirm-code'));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    // The text-settings panel's query is refreshed too, not just the users list
    const predicates = invalidateQueries.mock.calls
      .map(([arg]: any) => arg?.predicate)
      .filter(Boolean);
    expect(
      predicates.some((p: any) => p({ queryKey: ['/api/collection-reminders/users/u1'] }))
    ).toBe(true);
  });

  it('does not send a second confirm when Enter is pressed while one is in flight', async () => {
    let finish: (v: unknown) => void = () => {};
    apiRequest.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    renderDialog({ status: 'pending_confirmation', phoneNumber: '+14045550100', enabled: false });
    const input = screen.getByTestId('input-admin-sms-code');
    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(apiRequest).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(input, { key: 'Enter' });
    finish({ success: true });
    await waitFor(() => expect(screen.getByText('Confirmed - SMS enabled')).toBeInTheDocument());
    expect(apiRequest).toHaveBeenCalledTimes(1);
  });

  it('fills in the stored number when only the normalized one was saved', () => {
    renderDialog({ status: 'pending_confirmation', phoneNumber: '+14045550100', enabled: false });
    expect(screen.getByLabelText('Phone Number')).toHaveValue('+14045550100');
    expect(screen.getByTestId('button-admin-sms-send-code')).not.toBeDisabled();
  });
});
