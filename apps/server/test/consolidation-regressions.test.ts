import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { BadRequestException } from '@nestjs/common'
import { ConversationsController } from '../src/chat/conversations.controller.js'
import { assertUuid } from '../src/http-security.js'
import {
  assertCredentialUrlBinding,
  normalizeCustomGeminiBaseUrl,
  normalizeGeminiBaseUrl,
} from '../src/llm/llm-target.js'
import { resolveRealPathWithinRoot } from '../src/workbench/fs-utils.js'
import { submitDeterministicRerun } from '../src/workbench/run-persistence.js'

test('normalizeGeminiBaseUrl strips trailing slashes and /v1beta or /v1 suffixes', () => {
  assert.equal(normalizeGeminiBaseUrl(undefined), 'https://generativelanguage.googleapis.com')
  assert.equal(
    normalizeGeminiBaseUrl('https://generativelanguage.googleapis.com/v1beta/'),
    'https://generativelanguage.googleapis.com',
  )
  assert.equal(
    normalizeGeminiBaseUrl('https://relay.example.com/gemini/v1beta'),
    'https://relay.example.com/gemini',
  )
  assert.equal(
    normalizeGeminiBaseUrl('https://relay.example.com/gemini/v1/'),
    'https://relay.example.com/gemini',
  )
  assert.equal(
    normalizeCustomGeminiBaseUrl('https://generativelanguage.googleapis.com/v1beta'),
    undefined,
  )
  assert.equal(
    normalizeCustomGeminiBaseUrl('https://relay.example.com/v1beta'),
    'https://relay.example.com',
  )
})

test('assertCredentialUrlBinding rejects blank apiKey when endpoint changes', () => {
  assert.throws(
    () =>
      assertCredentialUrlBinding({
        hasSavedKey: true,
        savedUrl: 'https://cloud.a.example',
        nextUrl: 'https://cloud.b.example',
        providedKey: '   ',
      }),
    /API Key/,
  )
  assert.throws(
    () =>
      assertCredentialUrlBinding({
        hasSavedKey: true,
        savedUrl: 'https://cloud.a.example',
        nextUrl: 'https://cloud.b.example',
      }),
    /API Key/,
  )
  // Same URL or fresh key passes
  assert.doesNotThrow(() =>
    assertCredentialUrlBinding({
      hasSavedKey: true,
      savedUrl: 'https://cloud.a.example',
      nextUrl: 'https://cloud.a.example',
      providedKey: '',
    }),
  )
  assert.doesNotThrow(() =>
    assertCredentialUrlBinding({
      hasSavedKey: true,
      savedUrl: 'https://cloud.a.example',
      nextUrl: 'https://cloud.b.example',
      providedKey: 'fresh-secret-key',
    }),
  )
})

test('resolveRealPathWithinRoot blocks traversal and symlink escape outside rootDir', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-fs-sec-'))
  const rootDir = path.join(base, 'allowed')
  const outsideDir = path.join(base, 'secret')
  fs.mkdirSync(rootDir, { recursive: true })
  fs.mkdirSync(outsideDir, { recursive: true })

  const okFile = path.join(rootDir, 'ok.png')
  const secretFile = path.join(outsideDir, 'secret.txt')
  fs.writeFileSync(okFile, 'ok')
  fs.writeFileSync(secretFile, 'secret')

  try {
    const resolvedOk = resolveRealPathWithinRoot(rootDir, okFile)
    assert.ok(resolvedOk && resolvedOk.endsWith('ok.png'))

    const traversal = resolveRealPathWithinRoot(rootDir, path.join(rootDir, '..', 'secret', 'secret.txt'))
    assert.equal(traversal, null)

    const linkPath = path.join(rootDir, 'escape-link')
    let symlinkCreated = false
    try {
      fs.symlinkSync(secretFile, linkPath)
      symlinkCreated = true
    } catch {
      // On Windows without Developer Mode, symlinkSync may throw EPERM; test directory junction fallback
      try {
        fs.symlinkSync(outsideDir, linkPath, 'junction')
        symlinkCreated = true
      } catch {
        symlinkCreated = false
      }
    }

    if (symlinkCreated) {
      const target = fs.statSync(linkPath).isDirectory()
        ? path.join(linkPath, 'secret.txt')
        : linkPath
      assert.equal(resolveRealPathWithinRoot(rootDir, target), null)
    }
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('submitDeterministicRerun preserves workflowHash and randomizes seed keys', async () => {
  let capturedRunArgs: Record<string, unknown> | null = null
  let insertedValues: Record<string, unknown> | null = null

  const fakeDb = {
    insert: () => ({
      values: (vals: Record<string, unknown>) => {
        insertedValues = vals
        return {
          onConflictDoNothing: () => ({
            returning: async () => [
              {
                promptId: vals.promptId,
                conversationId: vals.conversationId,
                messageId: vals.messageId,
                toolCallId: vals.toolCallId,
                workflowId: vals.workflowId,
                workflowHash: vals.workflowHash,
                state: vals.state,
                vars: vals.vars,
                artifacts: vals.artifacts,
                starred: false,
                error: null,
                submittedAt: new Date('2026-01-01T00:00:00Z'),
                finishedAt: null,
              },
            ],
          }),
        }
      },
    }),
  }

  const fakeWorkbench = {
    outputDir: '/tmp/out',
    runtime: { driver: { runs: { get: () => undefined } } },
    getTools: () => [
      {
        name: 'comfyui_run',
        execute: async (args: Record<string, unknown>) => {
          capturedRunArgs = args
          return { promptId: 'new-prompt-123', state: 'queued' }
        },
      },
    ],
  }

  const dto = await submitDeterministicRerun(
    {
      db: fakeDb as never,
      workbench: fakeWorkbench as never,
      registerCallConversation: () => {},
      unregisterCallConversation: () => {},
      onRunRegistered: async () => {},
    },
    {
      conversationId: '11111111-1111-4111-8111-111111111111',
      fallbackWorkflowId: 'wf_demo',
      fallbackWorkflowHash: 'sha256-original-hash',
      fallbackVars: { prompt: 'cat', seed: 42, noise_seed: 99, random_seed: 7 },
      toolCallId: 'rerun-call',
      callId: 'rerun-1',
      errorFallbackMessage: 'failed',
    },
  )

  assert.equal(dto.workflowHash, 'sha256-original-hash')
  assert.ok(insertedValues && insertedValues['workflowHash'] === 'sha256-original-hash')
  assert.ok(capturedRunArgs)
  const sentVars = (capturedRunArgs as { vars: Record<string, unknown> }).vars
  assert.equal(sentVars.prompt, 'cat')
  assert.equal(typeof sentVars.seed, 'number')
  assert.equal(typeof sentVars.noise_seed, 'number')
  assert.equal(typeof sentVars.random_seed, 'number')
  assert.notEqual(sentVars.seed, 42)
  assert.notEqual(sentVars.noise_seed, 99)
  assert.notEqual(sentVars.random_seed, 7)
})

test('ConversationsController rejects malformed UUID with BadRequestException (HTTP 400)', async () => {
  assert.throws(() => assertUuid('not-a-uuid'), BadRequestException)

  const controller = new ConversationsController(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  )

  await assert.rejects(() => controller.detail('bad-id'), BadRequestException)
  await assert.rejects(() => controller.update('bad-id', { title: 'x' }), BadRequestException)
  await assert.rejects(() => controller.remove('bad-id'), BadRequestException)
})
