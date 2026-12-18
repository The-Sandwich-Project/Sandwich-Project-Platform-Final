/**
 * apiRequest offers "Save anyway" when the server refuses a status change
 * with a rule staff can override, and resends with the override flag.
 */
jest.mock('@/lib/socket-singleton', () => ({ getSocketInstance: () => null }));
jest.mock('@/lib/logger', () => ({ logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn(), info: jest.fn(), debug: jest.fn() } }));

import { apiRequest, setStatusOverrideConfirm } from '@/lib/queryClient';
import { STATUS_OVERRIDE_FLAG } from '@shared/status-override';

const json = (status: number, body: unknown) =>
  ({
    ok: status < 400,
    status,
    statusText: status < 400 ? 'OK' : 'Bad Request',
    headers: { get: () => 'application/json' },
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as unknown as Response;

const overridable = { error: 'MISSING_REASON', message: 'A reason or note is required to mark this event as "declined".', canOverride: true };

describe('apiRequest "Save anyway"', () => {
  let fetchMock: jest.Mock;
  beforeEach(() => {
    fetchMock = jest.fn();
    (global as any).fetch = fetchMock;
  });

  it('asks, and on yes resends the same request with the override flag', async () => {
    fetchMock.mockResolvedValueOnce(json(400, overridable)).mockResolvedValueOnce(json(200, { id: 7, status: 'declined' }));
    const confirm = jest.fn(() => true);
    setStatusOverrideConfirm(confirm);

    const result = await apiRequest('PATCH', '/api/event-requests/7', { status: 'declined' });

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Save anyway?'));
    expect(confirm.mock.calls[0][0]).toContain('A reason or note is required');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ status: 'declined', [STATUS_OVERRIDE_FLAG]: true });
    expect(result).toEqual({ id: 7, status: 'declined' });
  });

  it('on no, nothing is resent and the error is thrown as before', async () => {
    fetchMock.mockResolvedValueOnce(json(400, overridable));
    setStatusOverrideConfirm(() => false);
    await expect(apiRequest('PATCH', '/api/event-requests/7', { status: 'declined' })).rejects.toThrow('A reason or note');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not ask for an error that cannot be overridden', async () => {
    fetchMock.mockResolvedValueOnce(json(400, { error: 'INVALID_STATUS_TRANSITION', message: 'bad', canOverride: false }));
    const confirm = jest.fn(() => true);
    setStatusOverrideConfirm(confirm);
    await expect(apiRequest('PATCH', '/api/event-requests/7', { status: 'x' })).rejects.toThrow();
    expect(confirm).not.toHaveBeenCalled();
  });
});
