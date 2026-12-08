// The confirmation save must only ever be the conditional update: on errors
// it retries that same update, then gives up, and never falls back to an
// unconditional write that could overwrite a newer confirmation or code.
const returning = jest.fn();
jest.mock('../db', () => ({
  db: {
    update: () => ({ set: () => ({ where: () => ({ returning }) }) }),
  },
}));
const updateUser = jest.fn();
jest.mock('../storage-wrapper', () => ({ storage: { updateUser } }));

// eslint-disable-next-line import/first
import { claimSmsConfirmation } from '../services/sms-consent-confirm';

beforeEach(() => {
  returning.mockReset();
  updateUser.mockReset();
});

describe('claimSmsConfirmation', () => {
  it('reports whether this call confirmed the row', async () => {
    returning.mockResolvedValueOnce([{ id: 'u1' }]);
    await expect(claimSmsConfirmation('u1', '111111', {})).resolves.toBe(true);
    returning.mockResolvedValueOnce([]);
    await expect(claimSmsConfirmation('u1', '111111', {})).resolves.toBe(false);
  });

  it('retries the conditional update after a database error', async () => {
    returning.mockRejectedValueOnce(new Error('connection reset')).mockResolvedValueOnce([{ id: 'u1' }]);
    await expect(claimSmsConfirmation('u1', '111111', {})).resolves.toBe(true);
    expect(returning).toHaveBeenCalledTimes(2);
    expect(updateUser).not.toHaveBeenCalled();
  });

  it('gives up with the error instead of saving without the checks', async () => {
    returning.mockRejectedValue(new Error('database down'));
    await expect(claimSmsConfirmation('u1', '111111', {})).rejects.toThrow('database down');
    expect(returning).toHaveBeenCalledTimes(3);
    expect(updateUser).not.toHaveBeenCalled();
  });
});
