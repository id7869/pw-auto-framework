/**
 * 运行登录态徽标（v4）：展示真实解析结果（来源 + 策略 + 档案名），不含任何凭据。
 * 数据来自 Run.auth / Run.authCases（由 apps/api 在创建 run 时固化），前端不做推断。
 */
import type { RunAuthSnapshot } from '../api/types.ts';
import {
  AUTH_RESOLUTION_LABELS,
  AUTH_RESOLUTION_TONES,
  AUTH_STRATEGY_LABELS,
  AUTH_STRATEGY_TONES,
} from '../lib/labels.ts';
import { Badge } from './ui.tsx';

export function AuthBadges({ plan }: { plan: RunAuthSnapshot | null | undefined }) {
  if (plan === undefined || plan === null) return <Badge tone="neutral">无登录态</Badge>;
  return (
    <>
      <Badge tone={AUTH_RESOLUTION_TONES[plan.resolution ?? 'default']}>
        {AUTH_RESOLUTION_LABELS[plan.resolution ?? 'default']}
      </Badge>{' '}
      <Badge tone={AUTH_STRATEGY_TONES[plan.strategy]}>{AUTH_STRATEGY_LABELS[plan.strategy]}</Badge>
      {plan.profileName === null ? null : <span className="muted"> · {plan.profileName}</span>}
    </>
  );
}
