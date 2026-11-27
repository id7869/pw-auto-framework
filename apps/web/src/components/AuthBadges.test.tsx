import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { AuthBadges } from './AuthBadges.tsx';
import type { RunAuthSnapshot } from '../api/types.ts';

function plan(overrides: Partial<RunAuthSnapshot> = {}): RunAuthSnapshot {
  return {
    strategy: 'local-browser',
    profileId: 'authprof_1',
    profileName: '订单中心-测试账号',
    source: 'upload',
    savedAt: '2026-11-26T04:00:00.000Z',
    expiresAt: null,
    resolution: 'default',
    ...overrides,
  };
}

describe('components/AuthBadges · v4 运行登录态徽标', () => {
  it('无登录态 / 未解析 → 中性徽标', () => {
    expect(renderToStaticMarkup(<AuthBadges plan={null} />)).toContain('无登录态');
    expect(renderToStaticMarkup(<AuthBadges plan={undefined} />)).toContain('无登录态');
  });

  it('系统默认策略 + 本机浏览器 → 展示来源、策略与档案名', () => {
    const html = renderToStaticMarkup(<AuthBadges plan={plan()} />);
    expect(html).toContain('系统默认策略');
    expect(html).toContain('本机浏览器（自动刷新）');
    expect(html).toContain('订单中心-测试账号');
  });

  it('用例/运行显式指定 + 真登录（setup）→ 不展示档案名', () => {
    const explicit = renderToStaticMarkup(<AuthBadges plan={plan({ resolution: 'case' })} />);
    expect(explicit).toContain('用例显式指定');
    // v4 R17：运行级 override 单独一档
    const runLevel = renderToStaticMarkup(<AuthBadges plan={plan({ resolution: 'run' })} />);
    expect(runLevel).toContain('运行级显式指定');
    const setup = renderToStaticMarkup(
      <AuthBadges plan={plan({ strategy: 'setup', profileId: null, profileName: null, resolution: 'setup' })} />,
    );
    expect(setup).toContain('真登录（setup 预登录）');
    expect(setup).not.toContain('订单中心');
  });

  it('不注入 → 展示「不注入」而非伪造档案', () => {
    const html = renderToStaticMarkup(
      <AuthBadges plan={plan({ strategy: 'none', profileId: null, profileName: null, resolution: 'none' })} />,
    );
    expect(html).toContain('不注入');
    expect(html).toContain('不使用登录态');
  });
});
