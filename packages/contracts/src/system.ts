/**
 * 被测系统（System）合同：登录态归属与域名推断的唯一边界。
 *
 * v4 背景：登录态按“被测系统”继承——用例用 systemId 显式归属，未显式指定时
 * 由服务层用首个 goto 的 host 与 domains 匹配推断（0 命中 → null，多命中 → SYSTEM_AMBIGUOUS）。
 * 本文件只定义**数据形状与匹配规则**；推断、落库、审计由 apps/api 服务层实现。
 */

import { z } from 'zod';
import { httpUrlSchema, isoDateTimeSchema, makePageSchema, resourceIdSchema, type Page } from './common.ts';

/**
 * 域名条目：小写主机名，可带端口；**不含**协议、路径、通配符。
 * 例：app.example.com、127.0.0.1:4173。
 */
export const SYSTEM_DOMAIN_PATTERN =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*(?::\d{1,5})?$/;

export const systemDomainSchema = z
  .string()
  .min(1)
  .max(200)
  .regex(SYSTEM_DOMAIN_PATTERN, '域名必须是小写主机名（可带端口），例如 app.example.com 或 127.0.0.1:4173');

export const SYSTEM_DOMAIN_MAX = 20;

export const systemSchema = z
  .object({
    id: resourceIdSchema,
    name: z.string().min(1).max(100),
    /** 被测站点根地址（http/https），用于展示与相对路径解析 */
    baseUrl: httpUrlSchema.max(2048),
    /** 归属域名集合（推断用）；为空表示只能靠显式 systemId 归属 */
    domains: z.array(systemDomainSchema).max(SYSTEM_DOMAIN_MAX),
    enabled: z.boolean(),
    createdAt: isoDateTimeSchema,
    updatedAt: isoDateTimeSchema,
    deletedAt: isoDateTimeSchema.nullable(),
  })
  .strict();

export type System = z.infer<typeof systemSchema>;

export const createSystemRequestSchema = z
  .object({
    name: z.string().min(1).max(100),
    baseUrl: httpUrlSchema.max(2048),
    domains: z.array(systemDomainSchema).max(SYSTEM_DOMAIN_MAX).default([]),
    enabled: z.boolean().default(true),
  })
  .strict();

export type CreateSystemRequest = z.infer<typeof createSystemRequestSchema>;

export const patchSystemRequestSchema = z
  .object({
    name: z.string().min(1).max(100).optional(),
    baseUrl: httpUrlSchema.max(2048).optional(),
    domains: z.array(systemDomainSchema).max(SYSTEM_DOMAIN_MAX).optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, { message: '至少提供一个待更新字段' });

export type PatchSystemRequest = z.infer<typeof patchSystemRequestSchema>;

export const systemListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
  cursor: z.string().min(1).max(512).optional(),
  order: z.enum(['asc', 'desc']).default('desc'),
  q: z.string().min(1).max(100).optional(),
  /** 查询串是字符串：只接受字面量 true/false（不用 z.coerce.boolean：'false' 会被转成 true） */
  enabled: z
    .enum(['true', 'false'])
    .transform((value) => value === 'true')
    .optional(),
});

export type SystemListQuery = z.infer<typeof systemListQuerySchema>;

export const systemListResponseSchema = makePageSchema(systemSchema);

export type SystemListResponse = Page<System>;

/** 规范化为比较用的小写串（域名条目与 host 都走这里） */
function normalizeHost(value: string): string {
  return value.trim().toLowerCase();
}

function stripPort(host: string): string {
  const index = host.lastIndexOf(':');
  return index > 0 ? host.slice(0, index) : host;
}

/**
 * host（可带端口）是否命中某条系统域名。
 *
 * 规则（与 t5 归属推断共用，避免两处各写一套）：
 * - 大小写不敏感；
 * - 条目带端口时要求端口精确相等；
 * - 条目不带端口时，host 带任意端口都算命中（例如 app.example.com 命中 app.example.com:8443）。
 *
 * 局限：IPv6 字面量（[::1]:8080）不在此规则覆盖范围，需显式 systemId 归属。
 */
export function matchesSystemDomain(domain: string, host: string): boolean {
  const target = normalizeHost(domain);
  const actual = normalizeHost(host);
  if (target === '' || actual === '') return false;
  if (target === actual) return true;
  if (target.includes(':')) return false;
  return stripPort(actual) === target;
}

/** 在域名集合中查找首个命中项；无命中返回 null（多系统命中的判定在服务层） */
export function findMatchingSystemDomain(domains: readonly string[], host: string): string | null {
  for (const domain of domains) {
    if (matchesSystemDomain(domain, host)) return domain;
  }
  return null;
}
