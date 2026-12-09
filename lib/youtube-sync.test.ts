import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  extractVideoId,
  formatTimestamp,
  compute15SecondTimestamps,
  buildSynchronizedBatches,
  initLocalUploadSession,
  appendLocalUploadChunk,
  startLocalVideoNoteJob,
  getJobState,
  type ExtractedFrameRecord,
  type TranscriptCue,
} from './youtube-sync';

const execFileAsync = promisify(execFile);

test('extractVideoId parses YouTube lecture URLs accurately', () => {
  assert.equal(extractVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(extractVideoId('https://youtu.be/M7lc1UVf-VE?t=15'), 'M7lc1UVf-VE');
  assert.equal(extractVideoId('not-a-valid-url'), null);
});

test('compute15SecondTimestamps generates 15-second intervals for short and multi-hour lectures', () => {
  assert.deepEqual(compute15SecondTimestamps(10), [0]);
  assert.deepEqual(compute15SecondTimestamps(35), [0, 15, 30]);
  const twoHourTimestamps = compute15SecondTimestamps(7200);
  assert.equal(twoHourTimestamps.length, 480);
  assert.equal(twoHourTimestamps[0], 0);
  assert.equal(twoHourTimestamps[1], 15);
  assert.equal(twoHourTimestamps[479], 7185);
});

test('buildSynchronizedBatches preserves 100% of transcript across deleted (<40% diff) frames', () => {
  // Frame 0 at 0s kept, Frame 1 at 15s deleted (<40% diff), Frame 2 at 30s kept
  const keptFrames: ExtractedFrameRecord[] = [
    {
      frameIndex: 0,
      startSec: 0,
      endSec: 15,
      timestamp: formatTimestamp(0),
      timeRange: '00:00 - 00:15',
      fileName: 'frame_0000_00-00.webp',
      frameFile: '/tmp/frame_0000.webp',
      mimeType: 'image/webp',
      diffPercent: 100,
      frameSource: 'local-video',
      dataUrl: 'data:image/webp;base64,AAAA',
    },
    {
      frameIndex: 2,
      startSec: 30,
      endSec: 45,
      timestamp: formatTimestamp(30),
      timeRange: '00:30 - 00:45',
      fileName: 'frame_0002_00-30.webp',
      frameFile: '/tmp/frame_0002.webp',
      mimeType: 'image/webp',
      diffPercent: 62.5,
      frameSource: 'local-video',
      dataUrl: 'data:image/webp;base64,BBBB',
    },
  ];

  const transcript: TranscriptCue[] = [
    { start: 2, end: 8, duration: 6, timestamp: '00:02', text: 'Welcome to the lecture.' },
    { start: 18, end: 25, duration: 7, timestamp: '00:18', text: 'Spoken during deleted 15s frame.' },
    { start: 32, end: 40, duration: 8, timestamp: '00:32', text: 'Second slide explanation.' },
  ];

  const { synchronizedFrames, twoMinuteBatches } = buildSynchronizedBatches(
    keptFrames,
    transcript,
    45
  );

  assert.equal(synchronizedFrames.length, 2);
  // First kept frame spans 00:00 - 00:30 so the cue at 00:18 is preserved
  assert.equal(synchronizedFrames[0].timeRange, '00:00 - 00:30');
  assert.equal(synchronizedFrames[0].transcriptCues.length, 2);
  assert.ok(synchronizedFrames[0].transcriptText.includes('Spoken during deleted 15s frame.'));
  assert.equal(twoMinuteBatches.length, 1);
});

test('local video upload pipeline streams chunks, runs Faster-Whisper + 15s FFmpeg filter, preserves kept frames on completion, and cleans temp disk files', async () => {
  const tmpTestDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mp-unit-video-'));
  const sampleVideoPath = path.join(tmpTestDir, 'sample_lecture.mp4');
  const prevGeminiKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    // Generate a 17-second synthetic MP4 video with two visually distinct scenes (0-10s blue, 10-17s orange)
    // and a sine wave audio track so both frame @ 0s and frame @ 15s have >=40% visual difference
    await execFileAsync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=navy:s=320x180:d=10',
      '-f',
      'lavfi',
      '-i',
      'color=c=orange:s=320x180:d=7',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=17',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map',
      '[v]',
      '-map',
      '2:a',
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      sampleVideoPath,
    ]);

    const videoBuffer = await fs.readFile(sampleVideoPath);
    assert.ok(videoBuffer.length > 1000, 'Generated sample MP4 should not be empty');

    // Simulate chunked streaming upload (2 chunks)
    const half = Math.floor(videoBuffer.length / 2);
    const chunk0 = videoBuffer.subarray(0, half);
    const chunk1 = videoBuffer.subarray(half);

    const session = await initLocalUploadSession({
      fileName: 'Physics_Lecture_01.mp4',
      fileSize: videoBuffer.length,
      mimeType: 'video/mp4',
      totalChunks: 2,
    });

    await appendLocalUploadChunk({
      uploadId: session.uploadId,
      chunkIndex: 0,
      totalChunks: 2,
      chunkBuffer: chunk0,
    });
    const updatedSession = await appendLocalUploadChunk({
      uploadId: session.uploadId,
      chunkIndex: 1,
      totalChunks: 2,
      chunkBuffer: chunk1,
    });

    assert.equal(updatedSession.receivedBytes, videoBuffer.length);

    // Start local video pipeline asynchronously so we can observe keptFramesList during & after run
    const startedJob = await startLocalVideoNoteJob({
      uploadId: session.uploadId,
      waitForCompletion: false,
    });

    let sawKeptFramesDuringRun = false;
    let finalJob = await getJobState(startedJob.jobId);

    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      finalJob = await getJobState(startedJob.jobId);
      assert.ok(finalJob, 'Job state must exist');
      if (finalJob.keptFramesList.length > 0 && finalJob.status !== 'completed') {
        sawKeptFramesDuringRun = true;
      }
      if (finalJob.status === 'completed' || finalJob.status === 'error') {
        break;
      }
      await new Promise((r) => setTimeout(r, 100));
    }

    assert.ok(finalJob, 'Final job state should be present');
    assert.equal(finalJob.status, 'completed', `Expected completed but got error: ${finalJob.error}`);
    assert.equal(finalJob.progressPercent, 100);
    assert.ok(sawKeptFramesDuringRun, 'Kept frames must be populated and visible while pipeline is running');
    assert.ok(
      finalJob.keptFramesList.length > 0,
      'Kept frames list must remain accessible after completion so users can inspect/download frames'
    );
    assert.ok(
      finalJob.keptFramesList[0].dataUrl.startsWith('/api/youtube/jobs/'),
      'Kept frame dataUrl should use lightweight frame endpoint URL instead of multi-MB base64 polling payload'
    );
    assert.equal(finalJob.tempCleaned, true, 'Temp transcription and video files must be cleaned');
    assert.ok(finalJob.finalNote?.contentMarkdown, 'Refined final study note must be generated');

    const storageDirStillExists = await fs
      .stat(session.storageDir)
      .then(() => true)
      .catch(() => false);
    assert.equal(storageDirStillExists, false, 'Temporary storage directory must be deleted from disk');
  } finally {
    if (prevGeminiKey !== undefined) {
      process.env.GEMINI_API_KEY = prevGeminiKey;
    }
    await fs.rm(tmpTestDir, { recursive: true, force: true }).catch(() => {});
  }
});

test('appendLocalUploadChunk handles idempotent retries of the immediately preceding chunk', async () => {
  const session = await initLocalUploadSession({
    fileName: 'Lecture_Notes.pdf',
    fileSize: 10,
    mimeType: 'application/pdf',
    totalChunks: 2,
  });

  try {
    await appendLocalUploadChunk({
      uploadId: session.uploadId,
      chunkIndex: 0,
      totalChunks: 2,
      chunkBuffer: Buffer.from('hello'),
    });

    // Idempotent retry of chunk 0 should succeed without duplicating bytes
    const retried = await appendLocalUploadChunk({
      uploadId: session.uploadId,
      chunkIndex: 0,
      totalChunks: 2,
      chunkBuffer: Buffer.from('hello'),
    });
    assert.equal(retried.receivedBytes, 5);
    assert.equal(retried.receivedChunks, 1);

    const finalSess = await appendLocalUploadChunk({
      uploadId: session.uploadId,
      chunkIndex: 1,
      totalChunks: 2,
      chunkBuffer: Buffer.from('world'),
    });
    assert.equal(finalSess.receivedBytes, 10);
    assert.equal(finalSess.receivedChunks, 2);
  } finally {
    await fs.rm(session.storageDir, { recursive: true, force: true }).catch(() => {});
  }
});


