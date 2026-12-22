import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { drizzle } from 'drizzle-orm/pglite'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import type { WorkbenchDriver } from 'agent-comfyui-workbench-core/driver'
import { RunRegistry } from 'agent-comfyui-workbench-core/run'
import * as schema from '../src/database/schema.js'
import type { AtelierDb } from '../src/database/database.module.js'
import { SettingsService } from '../src/settings/settings.service.js'
import { CloudConfigService } from '../src/workbench/cloud-config.service.js'
import { createLiveWorkbenchDriver } from '../src/workbench/live-driver.js'
import { WorkbenchService } from '../src/workbench/workbench.service.js'
import { WorkflowsService } from '../src/workflows/workflows.service.js'

async function createTestDb(): Promise<{ db: AtelierDb; close: () => Promise<void> }> {
  const client = new PGlite()
  await client.exec(`
    CREATE TABLE app_settings (
      key TEXT PRIMARY KEY,
      value JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE generation_runs (
      prompt_id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL,
      message_id TEXT,
      tool_call_id TEXT,
      workflow_id TEXT NOT NULL,
      workflow_hash TEXT,
      state TEXT NOT NULL,
      vars JSONB NOT NULL DEFAULT '{}'::jsonb,
      artifacts JSONB NOT NULL DEFAULT '[]'::jsonb,
      starred BOOLEAN NOT NULL DEFAULT FALSE,
      error JSONB,
      parent_prompt_id TEXT,
      parent_asset_id UUID,
      submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      finished_at TIMESTAMPTZ
    );
  `)
  const db = drizzle(client, { schema }) as unknown as AtelierDb
  return { db, close: () => client.close() }
}

function withPluginDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-m4d-'))
  const prev = process.env.CWB_PLUGIN_DIR
  process.env.CWB_PLUGIN_DIR = dir
  return fn(dir).finally(() => {
    if (prev === undefined) delete process.env.CWB_PLUGIN_DIR
    else process.env.CWB_PLUGIN_DIR = prev
    fs.rmSync(dir, { recursive: true, force: true })
  })
}

function makeFakeDriver(
  tag: string,
  mode: 'local' | 'cloud',
  objectInfoCap: boolean,
  calls: Array<{ driver: string; op: string; promptId?: string; progressStream?: boolean }>,
): WorkbenchDriver {
  return {
    mode,
    capabilities: {
      graphEdit: true,
      localService: mode === 'local',
      wsPreview: objectInfoCap,
      workflowBundle: true,
      objectInfo: objectInfoCap,
    },
    workflows: {} as WorkbenchDriver['workflows'],
    assets: { isAuthorizedPath: () => true } as unknown as WorkbenchDriver['assets'],
    materials: { uploadsDir: () => '', personal: () => ({ tag }) } as unknown as WorkbenchDriver['materials'],
    nodes: { status: () => ({ state: 'external', baseUrl: `https://${tag}.example` }) } as unknown as WorkbenchDriver['nodes'],
    runs: {
      list: () => [],
      get: () => undefined,
      activeCount: () => 0,
      preview: () => undefined,
      submit: async input => {
        calls.push({ driver: tag, op: 'submit', promptId: `${tag}-p1`, progressStream: input.progressStream })
        return { pending: true, promptId: `${tag}-p1`, workflowId: input.workflowId, workflowHash: input.workflowHash } as never
      },
      poll: async (promptId, opts) => {
        calls.push({ driver: tag, op: 'poll', promptId, progressStream: opts?.progressStream })
        return { pending: true, promptId, workflowId: 'wf', workflowHash: 'h' } as never
      },
      cancel: async promptId => {
        calls.push({ driver: tag, op: 'cancel', promptId })
        return true
      },
      recordSubmit: () => {},
      recordUpdate: () => {},
      interrupt: async () => {
        calls.push({ driver: tag, op: 'interrupt' })
        return true
      },
      free: async () => {},
      assertWritable: () => {},
      resolveOutputDir: () => '',
    },
  }
}

test('liveDriver routes in-flight poll/cancel to original driver, defaults progressStream, and preserves base materials', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-live-drv-'))
  try {
    const runs = new RunRegistry(tmpDir)
    const calls: Array<{ driver: string; op: string; promptId?: string; progressStream?: boolean }> = []
    const baseDrv = makeFakeDriver('local', 'local', true, calls)
    const cloudDrv = makeFakeDriver('rh', 'cloud', false, calls)
    let progressEnabled = true

    const ctrl = createLiveWorkbenchDriver({
      initialDriver: baseDrv,
      baseDriver: baseDrv,
      runs,
      isProgressStreamEnabled: () => progressEnabled,
    })

    // Submit on local driver, then hot-switch to RunningHub cloud driver
    await ctrl.driver.runs.submit({ workflowId: 'wf1', workflow: {}, slots: [], vars: {}, outputDir: tmpDir, workflowHash: 'h' })
    ctrl.setDriver(cloudDrv)

    assert.equal(ctrl.driver.mode, 'cloud')
    // Base materials reference preserved across driver swap
    assert.strictEqual(ctrl.driver.materials, baseDrv.materials)
    assert.strictEqual(ctrl.driver.assets, baseDrv.assets)

    // Poll & cancel of local-p1 still route to local driver + default progressStream=true
    await ctrl.driver.runs.poll!('local-p1', { outputDir: tmpDir, workflowId: 'wf1', workflowHash: 'h' })
    progressEnabled = false
    await ctrl.driver.runs.poll!('local-p1', { outputDir: tmpDir, workflowId: 'wf1', workflowHash: 'h' })
    await ctrl.driver.runs.cancel!('local-p1')

    assert.equal(ctrl.isPerTaskPrompt('local-p1'), false)
    assert.equal(ctrl.isPerTaskPrompt('untracked-rh-id'), true)

    assert.deepEqual(calls, [
      { driver: 'local', op: 'submit', promptId: 'local-p1', progressStream: undefined },
      { driver: 'local', op: 'poll', promptId: 'local-p1', progressStream: true },
      { driver: 'local', op: 'poll', promptId: 'local-p1', progressStream: false },
      { driver: 'local', op: 'cancel', promptId: 'local-p1' },
    ])
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('CloudConfigService hot-switches local <-> custom-comfy <-> runninghub <-> local, enforces security guards, and updates run-config', async () => {
  await withPluginDir(async dir => {
    const { db, close } = await createTestDb()
    const settingsSvc = new SettingsService(db, { driver: 'pglite', pgvector: false, pgTrgm: false, close: async () => {} })
    await settingsSvc.onModuleInit()
    const wb = new WorkbenchService(db, settingsSvc)
    const cloudSvc = new CloudConfigService(wb, settingsSvc)

    try {
      const initialMaterials = wb.runtime.driver.materials
      assert.equal(wb.runtime.driver.mode, 'local')

      // 1. Security: reject disallowed apiKeyEnv (DEEPSEEK_API_KEY / DATABASE_URL)
      await assert.rejects(
        () => cloudSvc.upsertProfile({
          name: 'Bad Env',
          provider: 'comfy-cloud',
          endpoint: 'https://cloud.comfy.org',
          apiKeyEnv: 'DEEPSEEK_API_KEY',
        }),
        BadRequestException,
      )

      // 2. Security: reject embedded credentials & query/hash in endpoint
      await assert.rejects(
        () => cloudSvc.upsertProfile({
          name: 'Bad URL',
          provider: 'custom-comfy',
          endpoint: 'https://user:pass@gpu.example.com',
        }),
        BadRequestException,
      )
      await assert.rejects(
        () => cloudSvc.upsertProfile({
          name: 'Bad Query',
          provider: 'custom-comfy',
          endpoint: 'https://gpu.example.com?x=1',
        }),
        BadRequestException,
      )

      // 3. Create & activate custom-comfy profile
      const createdCustom = await cloudSvc.upsertProfile({
        name: 'My Proxy GPU',
        provider: 'custom-comfy',
        endpoint: 'https://gpu-a.example.com',
        apiKey: 'secret-token-1234',
        activate: true,
      })
      assert.equal(createdCustom.mode, 'cloud')
      assert.equal(wb.runtime.driver.mode, 'cloud')
      assert.equal(wb.getActiveCloudProvider(), 'custom-comfy')
      assert.equal(wb.getActiveCloudName(), 'My Proxy GPU')
      assert.strictEqual(wb.runtime.driver.materials, initialMaterials)
      assert.equal(createdCustom.profile.apiKeyMasked.includes('secret-token'), false)

      // 4. Security: URL + Key paired binding rejects endpoint change without fresh inline key
      await assert.rejects(
        () => cloudSvc.upsertProfile({
          id: createdCustom.profile.id,
          name: 'My Proxy GPU',
          provider: 'custom-comfy',
          endpoint: 'https://evil.example.com',
        }),
        BadRequestException,
      )
      await assert.rejects(
        () => cloudSvc.testConnection({
          id: createdCustom.profile.id,
          endpoint: 'https://evil.example.com',
        }),
        BadRequestException,
      )

      // 5. Create & activate RunningHub profile
      const createdRh = await cloudSvc.upsertProfile({
        name: 'My RunningHub',
        provider: 'runninghub',
        endpoint: 'https://www.runninghub.cn',
        apiKey: 'rh-key-9999',
        runninghub: { defaultAppId: 'app-100', pollIntervalMs: 1500 },
        activate: true,
      })
      assert.equal(createdRh.mode, 'cloud')
      assert.equal(wb.getActiveCloudProvider(), 'runninghub')
      assert.equal(wb.runtime.driver.capabilities.objectInfo, false)

      // 6. Rollback on invalid activation (missing required API key for comfy-cloud)
      const brokenSaved = await cloudSvc.upsertProfile({
        name: 'Broken Cloud',
        provider: 'comfy-cloud',
        endpoint: 'https://cloud.comfy.org',
        apiKeyEnv: 'COMFY_CLOUD_MISSING_TEST_KEY',
        activate: false,
      })
      await assert.rejects(
        () => cloudSvc.activateProfile(brokenSaved.profile.id),
        BadRequestException,
      )
      // Still on RunningHub, not corrupted
      assert.equal(wb.getActiveCloudProvider(), 'runninghub')

      // 7. Delete active RunningHub profile -> resets cleanly to local with preferLocal=true
      const deleted = await cloudSvc.deleteProfile(createdRh.profile.id)
      assert.equal(deleted.deleted, true)
      assert.equal(deleted.resetToLocal, true)
      assert.equal(deleted.mode, 'local')
      assert.equal(wb.runtime.driver.mode, 'local')
      assert.equal(wb.getActiveCloudProfileId(), null)

      // 8. Delete unknown profile -> 404
      await assert.rejects(() => cloudSvc.deleteProfile('no-such-profile'), NotFoundException)

      // 9. RunConfig GET / PUT isolated in custom pluginDir
      const cfg0 = await cloudSvc.getRunConfig()
      assert.equal(cfg0.progressStream, true)
      assert.equal(cfg0.runWait, 'async')

      const cfg1 = await cloudSvc.updateRunConfig({
        progressStream: false,
        runWait: 'sync',
        reactiveFollowup: 'all',
        autoCritiqueRetry: true,
      })
      assert.equal(cfg1.progressStream, false)
      assert.equal(cfg1.progressStreamSource, 'toggle')
      assert.equal(cfg1.runWait, 'sync')
      assert.equal(cfg1.runWaitSource, 'toggle')
      assert.equal(cfg1.reactiveFollowup, 'all')
      assert.equal(cfg1.autoCritiqueRetry, true)
      assert.equal(wb.isProgressStreamEnabled(), false)
      assert.equal(wb.getEffectiveRunWait(), 'sync')
      assert.equal(fs.existsSync(path.join(dir, 'settings.json')), true)

      // Turning reactiveFollowup off forces autoCritiqueRetry=false
      const cfg2 = await cloudSvc.updateRunConfig({ reactiveFollowup: 'off' })
      assert.equal(cfg2.reactiveFollowup, 'off')
      assert.equal(cfg2.autoCritiqueRetry, false)
    } finally {
      wb.beforeApplicationShutdown()
      await close()
    }
  })
})

test('WorkbenchService falls back to local on broken active cloud profile at startup', async () => {
  await withPluginDir(async dir => {
    fs.writeFileSync(
      path.join(dir, 'cloud-profiles.json'),
      JSON.stringify({
        version: 1,
        activeProfileId: 'broken-1',
        profiles: [
          {
            id: 'broken-1',
            name: 'Broken Comfy Cloud',
            provider: 'comfy-cloud',
            endpoint: 'https://cloud.comfy.org',
            apiKeyEnv: 'COMFY_CLOUD_NONEXISTENT_KEY',
            updatedAt: new Date().toISOString(),
          },
        ],
      }),
      'utf8',
    )
    const { db, close } = await createTestDb()
    const wb = new WorkbenchService(db)
    try {
      assert.equal(wb.runtime.driver.mode, 'local')
      assert.equal(wb.getActiveCloudProfileId(), null)
    } finally {
      wb.beforeApplicationShutdown()
      await close()
    }
  })
})

test('CloudConfigService testConnection refuses HTTP 3xx redirects on RunningHub', async () => {
  await withPluginDir(async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(302, { Location: 'http://127.0.0.1:9/steal' })
      res.end()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address() as { port: number }

    const { db, close } = await createTestDb()
    const settingsSvc = new SettingsService(db, { driver: 'pglite', pgvector: false, pgTrgm: false, close: async () => {} })
    await settingsSvc.onModuleInit()
    const wb = new WorkbenchService(db, settingsSvc)
    const cloudSvc = new CloudConfigService(wb, settingsSvc)
    try {
      const res = await cloudSvc.testConnection({
        provider: 'runninghub',
        endpoint: `http://127.0.0.1:${addr.port}`,
        apiKey: 'rh-secret',
      })
      assert.equal(res.ok, false)
      assert.match(res.detail, /重定向/)
    } finally {
      wb.beforeApplicationShutdown()
      await close()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

test('WorkflowsService reads, updates, validates, and clears RunningHub meta.cloud cleanly', async () => {
  await withPluginDir(async dir => {
    const workflowsDir = path.join(dir, 'workflows')
    fs.mkdirSync(workflowsDir, { recursive: true })
    fs.writeFileSync(
      path.join(workflowsDir, 'demo-rh.json'),
      JSON.stringify({
        '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'a.safetensors' } },
        '2': { class_type: 'SaveImage', inputs: { filename_prefix: 'out', images: ['1', 0] } },
      }),
      'utf8',
    )

    const fakeWb = {
      runtime: {
        workflowsDir,
        driver: {
          nodes: { objectInfo: async () => ({}) },
          workflows: { remove: () => true, audit: async () => ({ ok: true, dead: [], degraded: [] }), bootstrap: async () => ({ created: [], skipped: [] }) },
        },
      },
    } as unknown as WorkbenchService

    const svc = new WorkflowsService(fakeWb)
    const list0 = await svc.list()
    assert.equal('cloud' in list0.workflows[0]!, false)

    // Invalid provider rejected
    assert.throws(
      () => svc.update('demo-rh', { cloud: { provider: 'invalid' as 'runninghub', webappId: '123' } }),
      BadRequestException,
    )

    // Set RunningHub webappId + workflowId
    const res1 = svc.update('demo-rh', {
      cloud: { provider: 'runninghub', webappId: '  wb-123  ', workflowId: 'wf-456' },
    })
    assert.deepEqual(res1.cloud, { provider: 'runninghub', webappId: 'wb-123', workflowId: 'wf-456' })
    const detail1 = await svc.getDetail('demo-rh')
    assert.deepEqual(detail1.cloud, { provider: 'runninghub', webappId: 'wb-123', workflowId: 'wf-456' })

    // Clear via null -> cloud property omitted completely
    const res2 = svc.update('demo-rh', { cloud: null })
    assert.equal('cloud' in res2, false)
    const list2 = await svc.list()
    assert.equal('cloud' in list2.workflows[0]!, false)
  })
})
