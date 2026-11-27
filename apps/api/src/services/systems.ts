/**
 * 被测系统服务（v4）：CRUD + 用例归属推断。
 *
 * 归属规则（与 contracts 的 matchesSystemDomain 共用同一实现）：
 * - 用例显式 systemId 优先；
 * - 否则取首个 goto 的 host 匹配启用系统的 domains：0 命中 → null（不注入），多命中 → SYSTEM_AMBIGUOUS。
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  matchesSystemDomain,
  type CreateSystemRequest,
  type Page,
  type PatchSystemRequest,
  type System,
  type SystemListQuery,
} from '@pw-auto/contracts';
import { AppError } from '../errors.ts';
import {
  countSystems,
  insertSystem,
  listEnabledSystems,
  listSystems,
  requireSystem,
  softDeleteSystem,
  updateSystem,
} from '../repositories/systems.ts';

export interface SystemServiceDeps {
  db: DatabaseSync;
}

export interface CaseAttribution {
  systemId: string | null;
  host: string | null;
}

export class SystemService {
  private readonly db: DatabaseSync;

  constructor(deps: SystemServiceDeps) {
    this.db = deps.db;
  }

  list(query: SystemListQuery): Page<System> {
    return listSystems(this.db, query);
  }

  get(id: string): System {
    return requireSystem(this.db, id);
  }

  count(): number {
    return countSystems(this.db);
  }

  create(input: CreateSystemRequest): System {
    return insertSystem(this.db, input);
  }

  patch(id: string, patch: PatchSystemRequest): System {
    return updateSystem(this.db, id, patch);
  }

  remove(id: string): void {
    softDeleteSystem(this.db, id);
  }

  /** 首个 goto 的 host（小写）；无 goto / URL 非法返回 null */
  static hostOfSteps(steps: unknown): string | null {
    if (!Array.isArray(steps)) return null;
    for (const raw of steps) {
      if (raw === null || typeof raw !== 'object') continue;
      const step = raw as { action?: unknown; url?: unknown };
      if (step.action !== 'goto' || typeof step.url !== 'string') continue;
      const url = step.url.trim();
      if (url === '') continue;
      try {
        const host = new URL(url).host.toLowerCase();
        if (host !== '') return host;
      } catch {
        // 动态/相对地址无法静态推断：继续看后续 goto
      }
    }
    return null;
  }

  /** 域名推断：0 命中 null，1 命中返回 id，多命中 SYSTEM_AMBIGUOUS */
  attribute(steps: unknown): CaseAttribution {
    const host = SystemService.hostOfSteps(steps);
    if (host === null) return { systemId: null, host: null };
    const matched = listEnabledSystems(this.db).filter((system) =>
      system.domains.some((domain) => matchesSystemDomain(domain, host)),
    );
    if (matched.length === 0) return { systemId: null, host };
    if (matched.length > 1) {
      throw new AppError(
        'SYSTEM_AMBIGUOUS',
        '多个被测系统都能匹配域名 ' + host + '：' + matched.map((system) => system.name).join('、') + '；请在用例上显式指定 systemId',
        matched.map((system) => ({ path: 'systemId', message: '候选系统：' + system.name + '（' + system.id + '）' })),
      );
    }
    return { systemId: matched[0]!.id, host };
  }

  /** 用例归属：显式 systemId 优先（不存在 → 404），否则按首个 goto 推断 */
  resolveForCase(steps: unknown, explicitSystemId: string | null | undefined): string | null {
    if (explicitSystemId !== undefined && explicitSystemId !== null && explicitSystemId !== '') {
      requireSystem(this.db, explicitSystemId);
      return explicitSystemId;
    }
    return this.attribute(steps).systemId;
  }
}
