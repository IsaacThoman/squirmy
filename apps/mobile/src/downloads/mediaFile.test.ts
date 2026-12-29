import { File } from 'expo-file-system';
import { expect, it, vi } from 'vitest';
import { fetchCoverFile, transferTotalTracker, verifyMedia } from './mediaFile';

vi.mock('expo-file-system', () => ({ File: { downloadFileAsync: vi.fn() }, FileMode: { ReadOnly: 'r' } }));

function target(data: string) {
  const handle = { readBytes: vi.fn().mockResolvedValue(new TextEncoder().encode(data)), close: vi.fn() };
  const file = { exists: true, open: vi.fn(() => handle), delete: vi.fn() };
  return { file: file as unknown as File, handle };
}

const url = 'https://server.test/image?api_key=secret';

it.each(['', '  <!DOCTYPE html>', '<?xml version="1.0"?>', '{"subsonic-response":{}}'])('removes a successful cover response containing %j', async data => {
  const { file, handle } = target(data);
  await expect(fetchCoverFile(url, file, true)).rejects.toThrow('Couldn’t download the cover.');
  expect(handle.close).toHaveBeenCalledOnce();
  expect(file.delete).toHaveBeenCalledOnce();
});

it('removes a partial image and suppresses the native error containing credentials', async () => {
  const { file } = target('partial');
  vi.mocked(File.downloadFileAsync).mockRejectedValueOnce(new Error('Network unreachable ' + url));
  await expect(fetchCoverFile(url, file, true)).rejects.toThrow(/^Couldn’t download the cover\.$/);
  expect(file.open).not.toHaveBeenCalled();
  expect(file.delete).toHaveBeenCalledOnce();
});

it('reads only a prefix of authenticated media and skips the extra read for Squirmy covers', async () => {
  const { file, handle } = target('RIFF----WEBP');
  await fetchCoverFile(url, file, true);
  expect(handle.readBytes).toHaveBeenCalledWith(128);
  expect(handle.close).toHaveBeenCalledOnce();
  expect(file.delete).not.toHaveBeenCalled();
  await fetchCoverFile(url, file, false);
  expect(file.open).toHaveBeenCalledOnce();
  await expect(verifyMedia(target('fLaC').file, 'audio')).resolves.toBeUndefined();
  await expect(verifyMedia(target('{"error":1}').file, 'audio')).rejects.toThrow(/audio/);
});

it('keeps announced Content-Length and unknown lengths intact across terminal progress events', () => {
  const truncated = transferTotalTracker();
  expect(truncated(8_192, 4_000_000)).toBe(4_000_000);
  expect(truncated(120_000, 4_000_000)).toBe(4_000_000);
  expect(truncated(120_000, 120_000)).toBe(4_000_000);
  expect(truncated(120_000, -1)).toBe(4_000_000);

  const unknown = transferTotalTracker();
  expect(unknown(8_192, -1)).toBe(-1);
  expect(unknown(250_000, 250_000)).toBe(-1);

  const singleChunk = transferTotalTracker();
  expect(singleChunk(500, 500)).toBe(500);

  const invalid = transferTotalTracker();
  expect(invalid(100, Number.NaN)).toBe(-1);
  expect(invalid(100, Number.POSITIVE_INFINITY)).toBe(-1);
  expect(invalid(100, 0)).toBe(-1);
  expect(invalid(100, 1_000)).toBe(1_000);
});
