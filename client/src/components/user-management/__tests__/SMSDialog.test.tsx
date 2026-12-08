import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const apiRequest = jest.fn(async (..._args: any[]) => ({ success: true }));
jest.mock('@/lib/queryClient', () => ({
  apiRequest: (...args: any[]) => apiRequest(...args),
  queryClient: { invalidateQueries: jest.fn() },
}));
jest.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: jest.fn() }) }));
// The per-user text settings panel fetches its own data; not under test here.
jest.mock('../UserTextSettingsPanel', () => ({ UserTextSettingsPanel: () => null }));

import { SMSDialog } from '../SMSDialog';

function renderDialog(smsConsent?: Record<string, unknown>) {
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
      <SMSDialog user={user} open onOpenChange={() => {}} onUpdateSMS={() => {}} />
    </QueryClientProvider>
  );
}

describe('Manage SMS: confirm by text code', () => {
  beforeEach(() => apiRequest.mockClear());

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
});
