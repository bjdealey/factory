// @vitest-environment jsdom
import { beforeEach, expect, test, vi } from 'vitest';
import { setUp } from './settings-form.ts';

const get = vi.fn();
const set = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('chrome', { storage: { local: { get, set } } });
  document.body.innerHTML = '<input type="checkbox" id="show-title" /><p id="status"></p>';
});

const box = () => document.querySelector<HTMLInputElement>('#show-title')!;
const status = () => document.querySelector('#status')!.textContent;

test('shows what was saved, and saves a change', async () => {
  get.mockResolvedValue({ settings: { showTitle: false } });
  await setUp(document);
  expect(box().checked).toBe(false);
  box().click();
  await vi.waitFor(() => expect(status()).toBe('Saved.'));
  expect(set).toHaveBeenCalledWith({ settings: { showTitle: true } });
});

test('says so when the settings can not be read, and takes no change', async () => {
  get.mockRejectedValue(new Error('broken'));
  await setUp(document);
  expect(status()).toMatch(/couldn't be read/);
  expect(box().disabled).toBe(true);
});

test('says so when a change is not saved, and puts it back', async () => {
  get.mockResolvedValue({});
  set.mockRejectedValue(new Error('full'));
  await setUp(document);
  box().click();
  await vi.waitFor(() => expect(status()).toMatch(/couldn't be saved/));
  expect(box().checked).toBe(true);
});
