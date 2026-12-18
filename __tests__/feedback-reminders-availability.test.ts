/** @jest-environment node */

import { areFeedbackRemindersAvailable } from '../lib/reminders/availability';

describe('areFeedbackRemindersAvailable', () => {
  const original = process.env.CRON_SECRET;

  afterEach(() => {
    if (original === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = original;
  });

  it('is false without a CRON_SECRET, since the scheduled run would be refused', () => {
    delete process.env.CRON_SECRET;
    expect(areFeedbackRemindersAvailable()).toBe(false);
  });

  it('treats a blank CRON_SECRET as missing', () => {
    process.env.CRON_SECRET = '   ';
    expect(areFeedbackRemindersAvailable()).toBe(false);
  });

  it('is true once CRON_SECRET is set', () => {
    process.env.CRON_SECRET = 'scheduler-secret';
    expect(areFeedbackRemindersAvailable()).toBe(true);
  });
});
