/**
 * 被测系统页（v4）：系统 CRUD + 每系统登录态面板。
 *
 * 接口：/api/v1/systems、/systems/:id/auth、/auth/status、/auth/profiles（见 apps/api routes/systems.ts / routes/auth.ts）。
 * 纪律：页面只展示**元数据**（档案摘要），不展示也不请求任何 cookie 值；绝对路径一律不出现。
 */
import { useEffect, useMemo, useState } from 'react';
import type { ApiErrorInfo } from '../api/http.ts';
import { useApi } from '../api/context.tsx';
import type {
  AuthProfileSummary,
  AuthSettings,
  AuthStatus,
  AuthStrategy,
  SystemRecord,
} from '../api/types.ts';
import {
  AUTH_SOURCE_LABELS,
  AUTH_STATUS_LABELS,
  AUTH_STATUS_TONES,
  AUTH_STRATEGY_LABELS,
  AUTH_STRATEGY_TONES,
  errorCodeLabel,
} from '../lib/labels.ts';
import { Badge, Card, CheckboxField, ConfirmButton, EmptyState, ErrorState, KeyValueList, LoadingState, Notice, PageHeader, ReloadButton, SelectField, TextField } from '../components/ui.tsx';
import { useApiResource } from '../hooks/use-api-resource.ts';

const EMPTY_SYSTEM_FORM = { name: '', baseUrl: '', domainsText: '', enabled: true };

interface AuthFormState {
  strategy: AuthStrategy;
  profileId: string;
  loginCaseId: string;
  verifyUrl: string;
  allowLocalBrowser: boolean;
  autoRefresh: boolean;
  enabled: boolean;
}

const EMPTY_AUTH_FORM: AuthFormState = {
  strategy: 'none',
  profileId: '',
  loginCaseId: '',
  verifyUrl: '',
  allowLocalBrowser: false,
  autoRefresh: true,
  enabled: true,
};

function formOf(system: SystemRecord): typeof EMPTY_SYSTEM_FORM {
  return {
    name: system.name,
    baseUrl: system.baseUrl,
    domainsText: system.domains.join(', '),
    enabled: system.enabled,
  };
}

function authFormOf(settings: AuthSettings): AuthFormState {
  return {
    strategy: settings.strategy,
    profileId: settings.profileId ?? '',
    loginCaseId: settings.loginCaseId ?? '',
    verifyUrl: settings.verifyUrl ?? '',
    allowLocalBrowser: settings.allowLocalBrowser,
    autoRefresh: settings.autoRefresh,
    enabled: settings.enabled,
  };
}

function splitDomains(text: string): string[] {
  return text
    .split(/[,，\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item !== '');
}

function formatAge(ms: number | null): string {
  if (ms === null) return '—';
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours + ' 小时前';
  return Math.floor(hours / 24) + ' 天前';
}

function formatExpiry(ms: number | null): string {
  if (ms === null) return '无过期时间';
  if (ms <= 0) return '已过期';
  const hours = Math.floor(ms / 3600000);
  return hours < 48 ? hours + ' 小时后过期' : Math.floor(hours / 24) + ' 天后过期';
}

export function SystemsPage() {
  const api = useApi();
  const systems = useApiResource(() => api.listSystems({ limit: 50 }), []);
  const profiles = useApiResource(() => api.listAuthProfiles({ limit: 50 }), []);
  const cases = useApiResource(() => api.listCases({ limit: 100 }), []);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [systemForm, setSystemForm] = useState(EMPTY_SYSTEM_FORM);
  const [authForm, setAuthForm] = useState<AuthFormState>(EMPTY_AUTH_FORM);
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [statusError, setStatusError] = useState<ApiErrorInfo | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [uploadName, setUploadName] = useState('');
  const [uploadText, setUploadText] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<ApiErrorInfo | null>(null);

  const systemItems = systems.data?.items ?? [];
  const profileItems = profiles.data?.items ?? [];
  const caseItems = cases.data?.items ?? [];
  const selected = useMemo(
    () => systemItems.find((item) => item.id === selectedId) ?? null,
    [systemItems, selectedId],
  );

  useEffect(() => {
    if (selected === null) {
      setSystemForm(EMPTY_SYSTEM_FORM);
      return;
    }
    setSystemForm(formOf(selected));
  }, [selected]);

  useEffect(() => {
    if (selectedId === null) {
      setStatus(null);
      setStatusError(null);
      setAuthForm(EMPTY_AUTH_FORM);
      return;
    }
    let alive = true;
    setStatusLoading(true);
    void api.authStatus(selectedId).then((result) => {
      if (!alive) return;
      if (result.ok) {
        setStatus(result.data);
        setStatusError(null);
        setAuthForm(authFormOf(result.data.settings));
      } else {
        setStatusError(result.error);
      }
      setStatusLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [api, selectedId, systems.data]);

  const refreshAll = (): void => {
    systems.reload();
    profiles.reload();
  };

  const saveSystem = async (): Promise<void> => {
    setError(null);
    setNotice(null);
    const domains = splitDomains(systemForm.domainsText);
    const payload = {
      name: systemForm.name.trim(),
      baseUrl: systemForm.baseUrl.trim(),
      domains,
      enabled: systemForm.enabled,
    };
    if (payload.name === '' || payload.baseUrl === '') {
      setNotice('系统名称与根地址为必填项。');
      return;
    }
    const result =
      selectedId === null ? await api.createSystem(payload) : await api.patchSystem(selectedId, payload);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSelectedId(result.data.id);
    setNotice(selectedId === null ? '已创建被测系统。' : '已保存系统信息。');
    systems.reload();
  };

  const deleteSystem = async (): Promise<void> => {
    if (selectedId === null) return;
    setError(null);
    const result = await api.deleteSystem(selectedId);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setSelectedId(null);
    setNotice('已删除被测系统（软删除）。');
    systems.reload();
  };

  const saveAuth = async (): Promise<void> => {
    if (selectedId === null) return;
    setError(null);
    setNotice(null);
    const result = await api.putSystemAuth(selectedId, {
      strategy: authForm.strategy,
      profileId: authForm.profileId === '' ? null : authForm.profileId,
      loginCaseId: authForm.loginCaseId === '' ? null : authForm.loginCaseId,
      verifyUrl: authForm.verifyUrl.trim() === '' ? null : authForm.verifyUrl.trim(),
      allowLocalBrowser: authForm.allowLocalBrowser,
      autoRefresh: authForm.autoRefresh,
      enabled: authForm.enabled,
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNotice('已保存登录态设置。');
    systems.reload();
  };

  const refreshAuth = async (): Promise<void> => {
    if (selectedId === null) return;
    setError(null);
    setNotice(null);
    const result = await api.refreshSystemAuth(selectedId);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNotice('已从本机浏览器重新抓取登录态：' + result.data.profile.name);
    profiles.reload();
    systems.reload();
  };

  const uploadProfile = async (): Promise<void> => {
    setError(null);
    setNotice(null);
    if (uploadName.trim() === '' || uploadText.trim() === '') {
      setNotice('上传需要档案名与 storageState JSON。');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(uploadText);
    } catch {
      setNotice('storageState 不是合法 JSON。');
      return;
    }
    const record = parsed as { cookies?: unknown; origins?: unknown };
    if (!Array.isArray(record.cookies) || !Array.isArray(record.origins)) {
      setNotice('storageState 需要 cookies 与 origins 两个数组。');
      return;
    }
    const result = await api.uploadAuthProfile({
      name: uploadName.trim(),
      storageState: { cookies: record.cookies, origins: record.origins },
    });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setUploadName('');
    setUploadText('');
    setNotice('已上传登录态档案：' + result.data.name);
    profiles.reload();
  };

  const deleteProfile = async (profile: AuthProfileSummary): Promise<void> => {
    setError(null);
    const result = await api.deleteAuthProfile(profile.id);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setNotice('已删除登录态档案：' + profile.name);
    profiles.reload();
  };

  return (
    <div className="page">
      <PageHeader
        title="被测系统"
        description="按被测系统继承登录态：域名归属、登录态档案、预登录策略与状态徽标。本页只展示档案元数据，不展示任何 cookie 值。"
        actions={<ReloadButton onClick={refreshAll} label="刷新系统" />}
      />

      {notice ? (
        <Notice tone="success" title="操作完成">
          {notice}
        </Notice>
      ) : null}
      {error ? <Notice tone="danger" title="操作失败">{errorCodeLabel(error.code) + '：' + error.message}</Notice> : null}

      <div className="two-col-cards">
        <Card title="系统列表" description="选择系统后可编辑信息与登录态。">
          {systems.loading && systemItems.length === 0 ? <LoadingState label="正在加载系统…" /> : null}
          {systems.error && systemItems.length === 0 ? (
            <ErrorState error={systems.error} title="系统加载失败" onRetry={systems.reload} />
          ) : null}
          {!systems.loading && systemItems.length === 0 && systems.error === null ? (
            <EmptyState title="还没有被测系统" description="在右侧表单填写名称、根地址与域名后创建。" />
          ) : null}
          {systemItems.length > 0 ? (
            <ul className="list">
              {systemItems.map((system) => (
                <li key={system.id} className="list-item">
                  <button
                    type="button"
                    className={'button button-link' + (system.id === selectedId ? ' is-active' : '')}
                    onClick={() => setSelectedId(system.id)}
                  >
                    {system.name}
                  </button>
                  <span className="muted"> · {system.baseUrl} · {system.domains.join(', ') || '未配置域名'}</span>
                  {!system.enabled ? <Badge tone="warning">已停用</Badge> : <Badge tone="success">启用</Badge>}
                </li>
              ))}
            </ul>
          ) : null}
        </Card>

        <Card
          title={selectedId === null ? '新建系统' : '编辑系统'}
          description="域名用于按首个 goto 的 host 推断归属；多个系统命中同一域名时运行会被拒绝（SYSTEM_AMBIGUOUS）。"
          actions={selectedId === null ? null : <a className="button button-small" href="#/systems">新建</a>}
        >
          <TextField
            id="system-name"
            label="系统名称"
            value={systemForm.name}
            onChange={(value) => setSystemForm((prev) => ({ ...prev, name: value }))}
            placeholder="例如：订单中心"
          />
          <TextField
            id="system-base-url"
            label="根地址"
            value={systemForm.baseUrl}
            onChange={(value) => setSystemForm((prev) => ({ ...prev, baseUrl: value }))}
            placeholder="https://orders.example.com"
            hint="http(s) 绝对地址，用于展示与相对路径解析。"
          />
          <TextField
            id="system-domains"
            label="归属域名"
            value={systemForm.domainsText}
            onChange={(value) => setSystemForm((prev) => ({ ...prev, domainsText: value }))}
            placeholder="orders.example.com, pay.example.com"
            hint="小写主机名，可带端口；多个用逗号分隔。"
          />
          <CheckboxField
            id="system-enabled"
            label="启用该系统"
            checked={systemForm.enabled}
            onChange={(checked) => setSystemForm((prev) => ({ ...prev, enabled: checked }))}
          />
          <div className="card-actions-inline">
            <button type="button" className="button button-primary" onClick={() => void saveSystem()}>
              {selectedId === null ? '创建系统' : '保存系统'}
            </button>
            {selectedId === null ? null : (
              <ConfirmButton
                label="删除系统"
                question="确认删除该被测系统？已绑定用例会失去归属，但历史运行不受影响。"
                onConfirm={deleteSystem}
              />
            )}
          </div>
        </Card>
      </div>

      <Card
        title="登录态面板"
        description="策略三选一：本机浏览器（自动刷新）/ 真登录（setup 预登录）/ 不使用。setup 策略在每次运行时按系统串行预登录一次。"
      >
        {selectedId === null ? (
          <p className="muted">请先在左侧选择一个被测系统。</p>
        ) : (
          <>
            {statusLoading ? <LoadingState label="正在加载登录态…" /> : null}
            {statusError ? <ErrorState error={statusError} title="登录态加载失败" onRetry={() => systems.reload()} /> : null}
            {status ? (
              <KeyValueList
                ariaLabel="登录态状态"
                items={[
                  { label: '状态', value: <Badge tone={AUTH_STATUS_TONES[status.status]}>{AUTH_STATUS_LABELS[status.status]}</Badge> },
                  { label: '当前策略', value: <Badge tone={AUTH_STRATEGY_TONES[status.settings.strategy]}>{AUTH_STRATEGY_LABELS[status.settings.strategy]}</Badge> },
                  { label: '存档年龄', value: formatAge(status.ageMs) },
                  { label: '过期时间', value: formatExpiry(status.expiresInMs) },
                  {
                    label: '最近刷新',
                    value: status.profile === null ? '—' : status.profile.savedAt + '（' + AUTH_SOURCE_LABELS[status.profile.source] + '）',
                  },
                  { label: '本机浏览器', value: status.localBrowserAvailable ? '已允许接管（PW_AUTH_ALLOW_LOCAL_BROWSER=1）' : '未开启（默认关闭）' },
                  { label: '说明', value: status.reason ?? '—' },
                ]}
              />
            ) : null}

            <SelectField
              id="auth-strategy"
              label="登录态策略"
              value={authForm.strategy}
              onChange={(value) => setAuthForm((prev) => ({ ...prev, strategy: value as AuthStrategy }))}
              options={[
                { value: 'none', label: AUTH_STRATEGY_LABELS.none },
                { value: 'local-browser', label: AUTH_STRATEGY_LABELS['local-browser'] },
                { value: 'setup', label: AUTH_STRATEGY_LABELS.setup },
              ]}
            />

            {authForm.strategy === 'local-browser' ? (
              <SelectField
                id="auth-profile"
                label="登录态档案"
                value={authForm.profileId}
                onChange={(value) => setAuthForm((prev) => ({ ...prev, profileId: value }))}
                options={[
                  { value: '', label: '（未绑定）' },
                  ...profileItems.map((profile) => ({ value: profile.id, label: profile.name + '（' + AUTH_SOURCE_LABELS[profile.source] + '）' })),
                ]}
                hint="本机浏览器策略必须有档案；过期时可用「连接本机浏览器」重抓。"
              />
            ) : null}

            {authForm.strategy === 'setup' ? (
              <SelectField
                id="auth-login-case"
                label="登录配方用例"
                value={authForm.loginCaseId}
                onChange={(value) => setAuthForm((prev) => ({ ...prev, loginCaseId: value }))}
                options={[
                  { value: '', label: '（未选择）' },
                  ...caseItems.map((item) => ({ value: item.id, label: item.name })),
                ]}
                hint="必须是不绑定数据集的 steps 用例；运行时一次性预登录并保存存档。"
              />
            ) : null}

            <TextField
              id="auth-verify-url"
              label="校验地址（verifyUrl）"
              value={authForm.verifyUrl}
              onChange={(value) => setAuthForm((prev) => ({ ...prev, verifyUrl: value }))}
              placeholder="https://orders.example.com/protected"
              hint="登录后才会 200 的受保护页面；用于判定存档是否仍有效（被重定向到 /login 即失效）。"
            />

            <CheckboxField
              id="auth-allow-local"
              label="允许接管本机浏览器"
              checked={authForm.allowLocalBrowser}
              onChange={(checked) => setAuthForm((prev) => ({ ...prev, allowLocalBrowser: checked }))}
              hint="需要后端 PW_AUTH_ALLOW_LOCAL_BROWSER=1 才允许；否则保存返回 403。"
            />
            <CheckboxField
              id="auth-auto-refresh"
              label="过期自动刷新"
              checked={authForm.autoRefresh}
              onChange={(checked) => setAuthForm((prev) => ({ ...prev, autoRefresh: checked }))}
            />
            <CheckboxField
              id="auth-enabled"
              label="启用登录态"
              checked={authForm.enabled}
              onChange={(checked) => setAuthForm((prev) => ({ ...prev, enabled: checked }))}
            />

            <div className="card-actions-inline">
              <button type="button" className="button button-primary" onClick={() => void saveAuth()}>
                保存登录态设置
              </button>
              <button type="button" className="button" onClick={() => void refreshAuth()}>
                连接本机浏览器（重新抓取）
              </button>
            </div>
          </>
        )}
      </Card>

      <Card title="登录态档案" description="存档内容从不回显；这里只有名称、来源、大小、sha256 与过期时间。">
        <div className="card-actions-inline">
          <TextField
            id="profile-name"
            label="档案名"
            value={uploadName}
            onChange={setUploadName}
            placeholder="例如：订单中心-测试账号"
          />
        </div>
        <TextField
          id="profile-json"
          label="storageState JSON"
          value={uploadText}
          onChange={setUploadText}
          multiline={true}
          rows={6}
          placeholder='{"cookies":[...],"origins":[...]}'
          hint="从浏览器扩展或官方 state-save 导出后粘贴；上传上限 5 MiB。"
        />
        <div className="card-actions-inline">
          <button type="button" className="button" onClick={() => void uploadProfile()}>
            上传档案
          </button>
          <ReloadButton onClick={() => profiles.reload()} label="刷新档案" />
        </div>
        {profiles.loading && profileItems.length === 0 ? <LoadingState label="正在加载登录态档案…" /> : null}
        {profiles.error ? <ErrorState error={profiles.error} title="档案加载失败" onRetry={profiles.reload} /> : null}
        {profileItems.length > 0 ? (
          <ul className="list">
            {profileItems.map((profile) => (
              <li key={profile.id} className="list-item">
                <strong>{profile.name}</strong>
                <span className="muted">
                  {' '}
                  · {AUTH_SOURCE_LABELS[profile.source]} · {Math.round(profile.sizeBytes / 1024)} KiB ·{' '}
                  {profile.hasIndexedDB ? '含 IndexedDB' : '仅 cookies/localStorage'} ·{' '}
                  {profile.expiresAt === null ? '无过期时间' : '过期于 ' + profile.expiresAt}
                </span>
                <ConfirmButton label="删除" question={'确认删除档案 ' + profile.name + '？'} onConfirm={() => deleteProfile(profile)} />
              </li>
            ))}
          </ul>
        ) : null}
      </Card>
    </div>
  );
}
