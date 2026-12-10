import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ACTION_META, CASE_CONFIG_USE_KEYS, STEP_ACTIONS } from '@pw-auto/contracts';

import { elementScreenshotEmitter } from '../compiler/actionEmitters.ts';
import { ACTION_EMITTERS, STEP_FIXTURES, compileCaseSnapshot } from '../index.ts';
import type { CaseSnapshot } from '../types.ts';

const EXISTING_FILE = fileURLToPath(new URL('./helpers/v1-corpus.ts', import.meta.url));
const J = (value: unknown): string => JSON.stringify(value);

function snapshotWith(step: unknown, overrides: Partial<CaseSnapshot> = {}): CaseSnapshot {
  return {
    caseId: 'case_v2',
    name: 'v2 动作',
    mode: 'steps',
    code: null,
    tags: [],
    steps: [step],
    ...overrides,
  };
}

async function compileOne(step: unknown, overrides: Partial<CaseSnapshot> = {}) {
  const result = await compileCaseSnapshot(snapshotWith(step, overrides));
  return { result, source: result.specSource ?? '' };
}

interface EmitCase {
  action: string;
  step: Record<string, unknown>;
  includes: string[];
}

const TEST_ID = { by: 'testId', testId: 'x' } as const;

/**
 * 每个 v2 新动作一条发射断言：动作 → 官方 API 调用文本。
 * （v1 的 18 个动作由 compiler-golden 的逐字节快照锁定，这里只覆盖增量。）
 */
const EMIT_CASES: EmitCase[] = [
  { action: 'goBack', step: { action: 'goBack' }, includes: ['await page.goBack();'] },
  { action: 'goForward', step: { action: 'goForward' }, includes: ['await page.goForward();'] },
  { action: 'reload', step: { action: 'reload' }, includes: ['await page.reload();'] },
  {
    action: 'rightclick',
    step: { action: 'rightclick', target: TEST_ID },
    includes: ['await page.getByTestId("x").click({ button: "right" });'],
  },
  {
    action: 'type',
    step: { action: 'type', target: { by: 'placeholder', text: '姓名' }, value: 'abc' },
    includes: ['await page.getByPlaceholder("姓名").pressSequentially("abc");'],
  },
  { action: 'clear', step: { action: 'clear', target: TEST_ID }, includes: ['.clear();'] },
  { action: 'focus', step: { action: 'focus', target: TEST_ID }, includes: ['.focus();'] },
  { action: 'blur', step: { action: 'blur', target: TEST_ID }, includes: ['.blur();'] },
  {
    action: 'dragTo',
    step: { action: 'dragTo', target: TEST_ID, targetTo: { by: 'testId', testId: 'dst' } },
    includes: ['await page.getByTestId("x").dragTo(page.getByTestId("dst"));'],
  },
  {
    action: 'dragTo（坐标）',
    step: { action: 'dragTo', target: TEST_ID, targetTo: { by: 'testId', testId: 'dst' }, x: 10, y: 20 },
    includes: ['dragTo(page.getByTestId("dst"), { targetPosition: { x: 10, y: 20 } });'],
  },
  {
    action: 'setInputFiles',
    step: { action: 'setInputFiles', target: { by: 'css', selector: 'input[type=file]' }, files: [EXISTING_FILE] },
    includes: ['await page.locator("input[type=file]").setInputFiles(' + J(EXISTING_FILE) + ');'],
  },
  {
    action: 'dispatchEvent',
    step: { action: 'dispatchEvent', target: TEST_ID, eventType: 'drop', eventInit: '{"a":1}' },
    includes: ['dispatchEvent("drop", JSON.parse(' + J('{"a":1}') + '));'],
  },
  {
    action: 'scrollIntoViewIfNeeded',
    step: { action: 'scrollIntoViewIfNeeded', target: TEST_ID },
    includes: ['.scrollIntoViewIfNeeded();'],
  },
  { action: 'keyboardDown', step: { action: 'keyboardDown', key: 'Shift' }, includes: ['await page.keyboard.down("Shift");'] },
  { action: 'keyboardUp', step: { action: 'keyboardUp', key: 'Shift' }, includes: ['await page.keyboard.up("Shift");'] },
  { action: 'mouseMove', step: { action: 'mouseMove', x: 10, y: 20 }, includes: ['await page.mouse.move(10, 20);'] },
  { action: 'mouseWheel', step: { action: 'mouseWheel', x: 0, y: 100 }, includes: ['await page.mouse.wheel(0, 100);'] },
  // ---- N4 坐标与触屏（plan §5 N4 / 附录 B 第 1–4 条）：只追加，既有 18 个 v1 动作仍由 golden 逐字节锁定
  { action: 'mouseClick', step: { action: 'mouseClick', x: 120, y: 240 }, includes: ['await page.mouse.click(120, 240);'] },
  {
    action: 'mouseClick（button/clickCount/delay）',
    step: { action: 'mouseClick', x: 5, y: 6, button: 'right', clickCount: 2, delayMs: 50 },
    includes: ['await page.mouse.click(5, 6, { button: "right", clickCount: 2, delay: 50 });'],
  },
  {
    action: 'mouseDown',
    step: { action: 'mouseDown', x: 10, y: 20, button: 'left' },
    includes: ['await page.mouse.move(10, 20);', 'await page.mouse.down({ button: "left" });'],
  },
  {
    action: 'mouseUp',
    step: { action: 'mouseUp', x: 10, y: 20 },
    includes: ['await page.mouse.move(10, 20);', 'await page.mouse.up();'],
  },
  { action: 'tap', step: { action: 'tap', x: 30, y: 40 }, includes: ['await page.touchscreen.tap(30, 40);'] },
  { action: 'locatorTap', step: { action: 'locatorTap', target: TEST_ID }, includes: ['await page.getByTestId("x").tap();'] },
  // ---- P0-1 副作用断言（plan §5 N3）
  {
    action: 'expectNetworkSideEffect',
    step: { action: 'expectNetworkSideEffect', pattern: '**/api/search*', withinMs: 3000 },
    includes: [
      'await page.waitForRequest("**/api/search*", { timeout: 3000 });',
      "page.on('request', sideEffectRecord);",
      "page.off('request', sideEffectRecord);",
      '未观察到副作用',
    ],
  },
  {
    action: 'expectDomMutation',
    step: { action: 'expectDomMutation', target: TEST_ID, withinMs: 2000 },
    includes: ['const mutationBaseline = await page.getByTestId("x").ariaSnapshot();', '.poll(async () =>', '未观察到 DOM 变化'],
  },
  { action: 'expectHidden', step: { action: 'expectHidden', target: TEST_ID }, includes: ['.toBeHidden();'] },
  { action: 'expectAttached', step: { action: 'expectAttached', target: TEST_ID }, includes: ['.toBeAttached();'] },
  { action: 'expectDetached', step: { action: 'expectDetached', target: TEST_ID }, includes: ['.toBeDetached();'] },
  { action: 'expectEnabled', step: { action: 'expectEnabled', target: TEST_ID }, includes: ['.toBeEnabled();'] },
  { action: 'expectDisabled', step: { action: 'expectDisabled', target: TEST_ID }, includes: ['.toBeDisabled();'] },
  { action: 'expectEditable', step: { action: 'expectEditable', target: TEST_ID }, includes: ['.toBeEditable();'] },
  { action: 'expectFocused', step: { action: 'expectFocused', target: TEST_ID }, includes: ['.toBeFocused();'] },
  { action: 'expectInViewport', step: { action: 'expectInViewport', target: TEST_ID }, includes: ['.toBeInViewport();'] },
  { action: 'expectChecked', step: { action: 'expectChecked', target: TEST_ID }, includes: ['.toBeChecked();'] },
  { action: 'expectUnchecked', step: { action: 'expectUnchecked', target: TEST_ID }, includes: ['.not.toBeChecked();'] },
  { action: 'expectCount', step: { action: 'expectCount', target: TEST_ID, count: 3 }, includes: ['.toHaveCount(3);'] },
  {
    action: 'expectAttribute',
    step: { action: 'expectAttribute', target: TEST_ID, name: 'data-x', value: '1' },
    includes: ['.toHaveAttribute("data-x", "1");'],
  },
  {
    action: 'expectCSS',
    step: { action: 'expectCSS', target: TEST_ID, name: 'color', value: 'rgb(0, 0, 0)' },
    includes: ['.toHaveCSS("color", "rgb(0, 0, 0)");'],
  },
  {
    action: 'expectClass',
    step: { action: 'expectClass', target: TEST_ID, value: 'active', exact: false },
    includes: ['.toHaveClass(new RegExp("active"));'],
  },
  {
    action: 'expectScreenshot',
    step: { action: 'expectScreenshot', target: TEST_ID, name: 'a.png', fullPage: true },
    includes: ['.toHaveScreenshot("a.png", { fullPage: true });'],
  },
  {
    action: 'expectAriaSnapshot',
    step: { action: 'expectAriaSnapshot', target: TEST_ID, value: '- button "x"' },
    includes: ['.toMatchAriaSnapshot(' + J('- button "x"') + ');'],
  },
  {
    action: 'expectResponse',
    step: { action: 'expectResponse', url: '**/api', expectedStatus: 200 },
    includes: ['const response = await page.waitForResponse("**/api");', 'await expect(response.status()).toBe(200);'],
  },
  {
    action: 'waitForLoadState',
    step: { action: 'waitForLoadState', loadState: 'networkidle' },
    includes: ['await page.waitForLoadState("networkidle");'],
  },
  {
    action: 'waitForURL',
    step: { action: 'waitForURL', url: 'http://127.0.0.1:4174/next' },
    includes: ['await page.waitForURL("http://127.0.0.1:4174/next");'],
  },
  { action: 'waitForRequest', step: { action: 'waitForRequest', url: '**/x' }, includes: ['await page.waitForRequest("**/x");'] },
  {
    action: 'waitForResponse',
    step: { action: 'waitForResponse', url: '**/x', expectedStatus: 204 },
    includes: ['const waitResponse = await page.waitForResponse("**/x");', 'await expect(waitResponse.status()).toBe(204);'],
  },
  {
    action: 'waitForDownload',
    step: { action: 'waitForDownload', target: TEST_ID, savePath: 'f.bin' },
    includes: [
      'const downloadPromise = page.waitForEvent("download");',
      'await page.getByTestId("x").click();',
      'const download = await downloadPromise;',
      'await download.saveAs(test.info().outputPath("f.bin"));',
    ],
  },
  { action: 'waitForTimeout', step: { action: 'waitForTimeout', timeoutMs: 500 }, includes: ['await page.waitForTimeout(500);'] },
  {
    action: 'route（fulfill）',
    step: {
      action: 'route',
      url: '**/api',
      routeAction: 'fulfill',
      routeStatus: 200,
      routeBody: '{"ok":true}',
      routeContentType: 'application/json',
    },
    includes: [
      'await page.route("**/api", async (route) => {',
      '  await route.fulfill({ status: 200, body: ' + J('{"ok":true}') + ', contentType: "application/json" });',
    ],
  },
  { action: 'route（abort）', step: { action: 'route', url: '**/x', routeAction: 'abort' }, includes: ['  await route.abort();'] },
  {
    action: 'route（continue）',
    step: { action: 'route', url: '**/x', routeAction: 'continue' },
    includes: ['  await route.continue();'],
  },
  {
    action: 'route（fallback）',
    step: { action: 'route', url: '**/x', routeAction: 'fallback' },
    includes: ['  await route.fallback();'],
  },
  { action: 'unroute', step: { action: 'unroute', url: '**/api' }, includes: ['await page.unroute("**/api");'] },
  {
    action: 'dialogHandle（accept）',
    step: { action: 'dialogHandle', dialogAction: 'accept', value: 'hi' },
    includes: ['page.once("dialog", async (dialog) => {', '  await dialog.accept("hi");'],
  },
  {
    action: 'dialogHandle（dismiss）',
    step: { action: 'dialogHandle', dialogAction: 'dismiss' },
    includes: ['  await dialog.dismiss();'],
  },
  { action: 'newPage', step: { action: 'newPage' }, includes: ['await context.newPage();'] },
  { action: 'switchPage', step: { action: 'switchPage', tabIndex: 1 }, includes: ['page = context.pages()[1]!;'] },
  { action: 'closePage', step: { action: 'closePage' }, includes: ['await page.close();'] },
  {
    action: 'storageSave',
    step: { action: 'storageSave', path: 'state.json' },
    includes: ['await context.storageState({ path: test.info().outputPath("state.json") });'],
  },
  {
    action: 'storageLoad',
    step: { action: 'storageLoad', path: 'state.json' },
    includes: [
      'const authState = JSON.parse(await (await import("node:fs/promises")).readFile(test.info().outputPath("state.json"), "utf8"));',
      'await context.addCookies(authState.cookies);',
    ],
  },
  { action: 'cookiesClear', step: { action: 'cookiesClear' }, includes: ['await context.clearCookies();'] },
  {
    action: 'emulateMedia',
    step: { action: 'emulateMedia', colorScheme: 'dark' },
    includes: ['await page.emulateMedia({ colorScheme: "dark" });'],
  },
  { action: 'setOffline', step: { action: 'setOffline', offline: true }, includes: ['await context.setOffline(true);'] },
  {
    action: 'attach',
    step: { action: 'attach', attachName: 'a.txt', value: 'hi' },
    includes: ['await test.info().attach("a.txt", { body: "hi" });'],
  },
  {
    action: 'ariaSnapshot',
    step: { action: 'ariaSnapshot', name: 'a.yml' },
    includes: [
      'const ariaSnapshot = await page.ariaSnapshot();',
      'await test.info().attach("a.yml", { body: ariaSnapshot, contentType: "application/yaml" });',
    ],
  },
  {
    action: 'elementScreenshot',
    step: { action: 'elementScreenshot', target: TEST_ID },
    includes: [
      'await page.getByTestId("x").screenshot({ path: test.info().outputPath("element-screenshot-1-s1.png") });',
    ],
  },
  { action: 'pdf', step: { action: 'pdf', path: 'a.pdf' }, includes: ['await page.pdf({ path: test.info().outputPath("a.pdf") });'] },
  // P1 时钟族（plan §4.10）：只发官方 page.clock.*，参数只收 ISO 时间或毫秒
  { action: 'clockInstall', step: { action: 'clockInstall' }, includes: ['await page.clock.install();'] },
  {
    action: 'clockInstall（起算时间）',
    step: { action: 'clockInstall', isoTime: '2027-01-01T00:00:00Z' },
    includes: ['await page.clock.install({ time: "2027-01-01T00:00:00Z" });'],
  },
  {
    action: 'clockInstall（冻结）',
    step: { action: 'clockInstall', isoTime: '2027-01-01T00:00:00Z', fixed: true },
    includes: ['await page.clock.setFixedTime("2027-01-01T00:00:00Z");'],
  },
  {
    action: 'clockFastForward',
    step: { action: 'clockFastForward', ms: 86400000 },
    includes: ['await page.clock.fastForward(86400000);'],
  },
  { action: 'clockRunFor', step: { action: 'clockRunFor', ms: 1000 }, includes: ['await page.clock.runFor(1000);'] },
  {
    action: 'clockPauseAt',
    step: { action: 'clockPauseAt', isoTime: '2027-01-01T00:00:00Z' },
    includes: ['await page.clock.pauseAt("2027-01-01T00:00:00Z");'],
  },
  { action: 'clockResume', step: { action: 'clockResume' }, includes: ['await page.clock.resume();'] },
  {
    action: 'apiRequest',
    step: { action: 'apiRequest', method: 'POST', url: 'http://127.0.0.1:4174/api', body: '{"a":1}', expectedStatus: 201 },
    includes: [
      'const apiResponse = await request.fetch("http://127.0.0.1:4174/api", { method: "POST", data: ' + J('{"a":1}') + ' });',
      'await expect(apiResponse.status()).toBe(201);',
    ],
  },
];

const V1_ACTIONS = [
  'goto',
  'click',
  'dblclick',
  'fill',
  'press',
  'select',
  'check',
  'uncheck',
  'hover',
  'waitFor',
  'expectVisible',
  'expectText',
  'expectValue',
  'expectURL',
  'expectTitle',
  'screenshot',
  'setViewport',
  'semantic',
];

describe('compiler/actionEmitters · 发射器表完整性', () => {
  it('ACTION_EMITTERS 与 contracts 的 STEP_ACTIONS 完全一致（不多不少）', () => {
    expect(Object.keys(ACTION_EMITTERS).sort()).toEqual([...STEP_ACTIONS].sort());
  });

  it('除 v1 的 18 个动作外，全部动作都有发射断言', () => {
    const covered = new Set(EMIT_CASES.map((entry) => entry.action.split('（')[0]));
    const missing = STEP_ACTIONS.filter((action) => !covered.has(action) && !V1_ACTIONS.includes(action));
    expect(missing).toEqual([]);
  });

  it('每个发射器都是函数', () => {
    for (const [action, emitter] of Object.entries(ACTION_EMITTERS)) {
      expect(typeof emitter, action).toBe('function');
    }
  });

  it('ACTION_EMITTERS.elementScreenshot 直接复用 elementScreenshotEmitter（单一发射实现）', () => {
    expect(ACTION_EMITTERS.elementScreenshot).toBe(elementScreenshotEmitter);
  });
});

describe('compiler/actionEmitters · 每个 v2 动作的官方发射文本', () => {
  for (const entry of EMIT_CASES) {
    it(entry.action + ' → 官方 API', async () => {
      const { result, source } = await compileOne({ id: 's1', ...entry.step });
      expect(result.errors, entry.action + ' 不应有编译错误').toEqual([]);
      expect(result.ok).toBe(true);
      for (const fragment of entry.includes) {
        expect(source, entry.action + ' 缺少片段：' + fragment).toContain(fragment);
      }
    });
  }
});

describe('compiler/actionEmitters · v2 定位器与配置', () => {
  it('pipeline：filter({has}) + nth + and/or/child 全部走官方链式 API', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'click',
      target: {
        by: 'pipeline',
        root: { by: 'css', selector: '.card' },
        ops: [
          { op: 'filter', has: { by: 'text', text: '甲' }, hasText: '乙' },
          { op: 'nth', index: 0 },
          { op: 'and', target: { by: 'testId', testId: 'ok' } },
          { op: 'or', target: { by: 'testId', testId: 'alt' } },
          { op: 'child', target: { by: 'css', selector: '.inner' } },
        ],
      },
    });
    expect(result.errors).toEqual([]);
    expect(source).toContain(
      'page.locator(".card")' +
        '.filter({ hasText: "乙", has: page.getByText("甲") })' +
        '.nth(0)' +
        '.and(page.getByTestId("ok"))' +
        '.or(page.getByTestId("alt"))' +
        '.locator(".inner")',
    );
  });

  it('frame 目标 → page.frameLocator(...)；pipeline 的 frame 算子 → .contentFrame()', async () => {
    // 单独的 frame 目标产出的是 FrameLocator（不可 click）→ 编译期明确拒绝，避免运行期怪错
    const bare = await compileOne({ id: 's1', action: 'click', target: { by: 'frame', name: 'inner' } });
    expect(bare.result.ok).toBe(false);
    expect(bare.result.errors[0]?.message).toContain('元素定位器');

    // 正确姿势：pipeline 的 root 是 frame，child 定位到 iframe 内的元素
    const inFrame = await compileOne({
      id: 's1',
      action: 'click',
      target: {
        by: 'pipeline',
        root: { by: 'frame', name: 'inner' },
        ops: [{ op: 'child', target: { by: 'testId', testId: 'x' } }],
      },
    });
    expect(inFrame.result.errors).toEqual([]);
    expect(inFrame.source).toContain('page.frameLocator(' + J('iframe[name="inner"]') + ').getByTestId("x")');

    // frame 算子的 target 描述 iframe 元素本身：<locator>.contentFrame()
    const contentFrame = await compileOne({
      id: 's1',
      action: 'expectVisible',
      target: {
        by: 'pipeline',
        root: { by: 'css', selector: '.card' },
        ops: [
          { op: 'frame', target: { by: 'css', selector: 'iframe' } },
          { op: 'child', target: { by: 'css', selector: '.inner' } },
        ],
      },
    });
    expect(contentFrame.result.errors).toEqual([]);
    expect(contentFrame.source).toContain('page.locator(".card").locator("iframe").contentFrame().locator(".inner")');
  });

  it('xpath 产生 XPATH_SELECTOR 告警，并编译为 locator("xpath=…")', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'click',
      target: { by: 'xpath', selector: '//div[@id="x"]' },
    });
    expect(result.warnings.map((warning) => warning.code)).toContain('XPATH_SELECTOR');
    expect(source).toContain('page.locator(' + J('xpath=//div[@id="x"]') + ')');
  });

  it('role 状态位 → getByRole 的 checked/disabled 等状态', async () => {
    const { source } = await compileOne({
      id: 's1',
      action: 'expectChecked',
      target: { by: 'role', role: 'checkbox', name: '同意', checked: true, disabled: false },
    });
    expect(source).toContain('page.getByRole("checkbox", { name: "同意", checked: true, disabled: false })');
  });

  it('strictMode=first/last 在未显式索引时补 .first()/.last()；显式 nth 不再追加', async () => {
    const first = await compileOne({ id: 's1', action: 'click', target: { by: 'css', selector: '.x' }, strictMode: 'first' });
    expect(first.source).toContain('page.locator(".x").first().click();');
    const last = await compileOne({
      id: 's1',
      action: 'click',
      target: { by: 'pipeline', root: { by: 'css', selector: '.x' }, ops: [{ op: 'nth', index: 2 }] },
      strictMode: 'last',
    });
    expect(last.source).toContain('page.locator(".x").nth(2).click();');
  });

  it('soft 断言 → expect.soft(...)', async () => {
    const { source } = await compileOne({ id: 's1', action: 'expectVisible', target: TEST_ID, soft: true });
    expect(source).toContain('await expect.soft(page.getByTestId("x")).toBeVisible();');
  });

  it('select 多值 → 官方 selectOption 字符串数组；单值保持字符串字面量', async () => {
    const multi = await compileOne({
      id: 's1',
      action: 'select',
      target: { by: 'label', text: '城市' },
      value: '北京, 上海',
    });
    expect(multi.source).toContain('.selectOption(["北京", "上海"]);');
    const single = await compileOne({
      id: 's1',
      action: 'select',
      target: { by: 'label', text: '城市' },
      value: '北京',
    });
    expect(single.source).toContain('.selectOption("北京");');
  });

  it('用例级 config：test.use / describe.configure / title 选项 / testStatus / projects', async () => {
    const { result, source } = await compileOne(
      { id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' },
      {
        config: {
          use: { viewport: '1280x720', locale: 'zh-CN' },
          serial: true,
          retries: 1,
          timeoutMs: 90_000,
          tags: ['@smoke'],
          annotations: [{ type: 'issue', description: 'BUG-1' }],
          projects: ['chromium-desktop'],
          testStatus: 'skip',
        },
      },
    );
    expect(result.errors).toEqual([]);
    expect(source).toContain("test.describe.configure({ mode: 'serial', retries: 1, timeout: 90000 });");
    expect(source).toContain('test.use({ "locale": "zh-CN", "viewport": "1280x720" });');
    expect(source).toContain('{ tag: ["@smoke"], annotation: [{"type":"issue","description":"BUG-1"}] }, async ({ page }) => {');
    expect(source).toContain('test.skip(!["chromium-desktop"].includes(test.info().project.name), "用例仅在这些项目运行");');
    expect(source).toContain('test.skip(true, "用例配置 testStatus=skip");');
  });

  it('用例级 config 非法 → VALIDATION_FAILED（不静默忽略）', async () => {
    const { result } = await compileOne({ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' }, {
      config: { use: { 'evil-key': 'x' } } as never,
    });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('VALIDATION_FAILED');
  });

  it('需要 context/request 时才把 fixture 加进 test 回调签名', async () => {
    const plain = await compileOne({ id: 's1', action: 'goto', url: 'http://127.0.0.1:4174/' });
    expect(plain.source).toContain('async ({ page }) => {');
    const withContext = await compileOne({ id: 's1', action: 'newPage' });
    expect(withContext.source).toContain('async ({ page, context }) => {');
    const withRequest = await compileOne({ id: 's1', action: 'apiRequest', method: 'GET', url: 'http://127.0.0.1:4174/api' });
    expect(withRequest.source).toContain('async ({ page, request }) => {');
  });

  it('setInputFiles 静态绝对路径不存在 → INVALID_STEP（编译期拦截）', async () => {
    const missing = fileURLToPath(new URL('./helpers/definitely-missing.txt', import.meta.url));
    const { result } = await compileOne({
      id: 's1',
      action: 'setInputFiles',
      target: { by: 'css', selector: 'input[type=file]' },
      files: [missing],
    });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('INVALID_STEP');
    expect(result.errors[0]?.message).toContain('不存在');
  });

  it('STEP_FIXTURES 只声明 context/request，且键都是合法动作', () => {
    for (const [action, fixtures] of Object.entries(STEP_FIXTURES)) {
      expect(STEP_ACTIONS as readonly string[]).toContain(action);
      for (const fixture of fixtures ?? []) expect(['context', 'request']).toContain(fixture);
    }
  });

  it('contracts 的用例配置白名单可用（前端配置不会被静默丢弃）', () => {
    expect(CASE_CONFIG_USE_KEYS.length).toBeGreaterThan(10);
    expect(ACTION_META.expectVisible.soft).toBe(true);
  });
});

describe('compiler/actionEmitters · screenshot 语义（v1 整页 / elementScreenshot 元素）', () => {
  it('screenshot 即使带 target 也是整页截图（target 不参与发射、不产生定位告警）', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'screenshot',
      target: { by: 'css', selector: '#submit' },
      fullPage: true,
    });
    expect(result.errors).toEqual([]);
    expect(result.warnings.map((warning) => warning.code)).not.toContain('CSS_SELECTOR');
    expect(source).toContain(
      'await page.screenshot({ path: test.info().outputPath("screenshot-1-s1.png"), fullPage: true });',
    );
    expect(source).not.toContain('page.locator("#submit").screenshot');
    expect(source).not.toContain('#submit');
  });

  it('elementScreenshot 带 target → locator.screenshot({ path: test.info().outputPath(...) })', async () => {
    const { result, source } = await compileOne({
      id: 's1',
      action: 'elementScreenshot',
      target: TEST_ID,
      fullPage: true,
      timeoutMs: 2500,
    });
    expect(result.errors).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.warnings.map((warning) => warning.code)).toContain('ELEMENT_SCREENSHOT_FULLPAGE_IGNORED');
    expect(source).toContain(
      'await page.getByTestId("x").screenshot({ path: test.info().outputPath("element-screenshot-1-s1.png"), timeout: 2500 });',
    );
    expect(source).toContain('步骤 1/1：元素截图');
  });

  it('elementScreenshot 无 target → INVALID_STEP（不静默降级成整页）', async () => {
    const { result, source } = await compileOne({ id: 's1', action: 'elementScreenshot' });
    expect(result.ok).toBe(false);
    expect(result.errors[0]?.code).toBe('INVALID_STEP');
    expect(result.errors[0]?.path).toBe('steps[0].target');
    expect(source).toBe('');
  });
});
