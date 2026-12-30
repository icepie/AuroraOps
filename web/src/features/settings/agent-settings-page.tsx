import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  getAgentConfig,
  saveAgentConfig,
  testAgentConfig,
  type AgentAPIProtocol,
  type AgentConfigSavePayload,
} from '../../api/agent';
import { ApiError } from '../../api/client';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';
import {
  Badge,
  Button,
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Checkbox,
  Feedback,
  Input,
  PendingRows,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
  appToast,
} from '../../components/ui';
import { FormField, PageContent, PageHeader, PageShell } from '../../components/patterns';

const configKey = ['ops-agent-config'] as const;

export function AgentSettingsPage() {
  const { isSuper } = useAccess();
  const { session, invalidate } = useSession();
  const qc = useQueryClient();

  const query = useQuery({
    queryKey: configKey,
    enabled: Boolean(isSuper && session?.token),
    queryFn: ({ signal }) => getAgentConfig(session!.token, signal),
  });

  const [enabled, setEnabled] = useState(false);
  const [api, setApi] = useState<AgentAPIProtocol>('openai-completions');
  const [baseUrl, setBaseUrl] = useState('https://api.openai.com/v1');
  const [apiKey, setApiKey] = useState('');
  const [clearApiKey, setClearApiKey] = useState(false);
  const [model, setModel] = useState('');
  const [maxOutputTokens, setMaxOutputTokens] = useState('8192');
  const [maxTurns, setMaxTurns] = useState('25');
  const [reasoningEffort, setReasoningEffort] = useState('off');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [allowCua, setAllowCua] = useState(true);
  const [allowExec, setAllowExec] = useState(true);
  const [allowFiles, setAllowFiles] = useState(true);
  const [allowTelemetry, setAllowTelemetry] = useState(true);

  useEffect(() => {
    if (query.error instanceof ApiError && query.error.code === 401) invalidate();
  }, [invalidate, query.error]);

  useEffect(() => {
    const d = query.data;
    if (!d) return;
    setEnabled(d.enabled);
    setApi(d.api || 'openai-completions');
    setBaseUrl(d.baseUrl || '');
    setApiKey('');
    setClearApiKey(false);
    setModel(d.model || '');
    setMaxOutputTokens(String(d.maxOutputTokens || 8192));
    setMaxTurns(String(d.maxTurns || 25));
    setReasoningEffort(d.reasoningEffort || 'off');
    setSystemPrompt(d.systemPrompt || '');
    setAllowCua(d.allowCua);
    setAllowExec(d.allowExec);
    setAllowFiles(d.allowFiles);
    setAllowTelemetry(d.allowTelemetry);
  }, [query.data]);

  const saveMut = useMutation({
    mutationFn: (payload: AgentConfigSavePayload) => saveAgentConfig(session!.token, payload),
    onSuccess: (next) => {
      qc.setQueryData(configKey, next);
      void qc.invalidateQueries({ queryKey: ['ops-agent-status'] });
      setApiKey('');
      setClearApiKey(false);
      appToast.success(next.enabled ? '智能体配置已保存并启用' : '智能体配置已保存（当前已关闭）');
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '保存智能体配置失败');
    },
  });

  const testMut = useMutation({
    mutationFn: () =>
      testAgentConfig(session!.token, {
        api,
        baseUrl: baseUrl.trim(),
        apiKey: apiKey.trim() || undefined,
        model: model.trim(),
      }),
    onSuccess: (res) => {
      appToast.success(`连通性测试成功（${res.latencyMs}ms）：${res.reply || 'OK'}`);
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '模型连通性测试失败');
    },
  });

  if (!isSuper || !session) {
    return (
      <PageShell>
        <PageHeader title="智能体配置" subtitle="配置全局运维智能体开关、大模型接入参数与受控工具权限。" />
        <PageContent size="narrow">
          <Feedback title="没有访问权限">仅超级管理员可修改智能体系统配置。</Feedback>
        </PageContent>
      </PageShell>
    );
  }

  if (query.isPending) {
    return (
      <PageShell>
        <PageHeader title="智能体配置" subtitle="配置全局运维智能体开关、大模型接入参数与受控工具权限。" />
        <PageContent size="narrow">
          <Card>
            <PendingRows label="正在加载智能体配置" />
          </Card>
        </PageContent>
      </PageShell>
    );
  }

  if (!query.data) {
    return (
      <PageShell>
        <PageHeader title="智能体配置" subtitle="配置全局运维智能体开关、大模型接入参数与受控工具权限。" />
        <PageContent size="narrow">
          <Feedback title="无法加载智能体配置" retry={() => void query.refetch()}>
            请检查网络连接后点击重试。
          </Feedback>
        </PageContent>
      </PageShell>
    );
  }

  const handleSave = () => {
    saveMut.mutate({
      enabled,
      api,
      baseUrl: baseUrl.trim(),
      apiKey: apiKey.trim() || undefined,
      clearApiKey,
      model: model.trim(),
      maxOutputTokens: Math.max(256, Math.min(128000, Number(maxOutputTokens) || 8192)),
      maxTurns: Math.max(1, Math.min(100, Number(maxTurns) || 25)),
      reasoningEffort: reasoningEffort === 'off' ? '' : reasoningEffort,
      systemPrompt,
      allowCua,
      allowExec,
      allowFiles,
      allowTelemetry,
    });
  };

  return (
    <PageShell>
      <PageHeader
        title="智能体配置"
        subtitle="统一管理 AuroraOps 智能体功能开关、大语言模型接入参数与设备工具授权（默认关闭）。"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {query.data.enabled && (
              <Link to="/ops/agent" className="inline-flex no-underline">
                <Button kind="secondary">前往智能体工作台</Button>
              </Link>
            )}
            <Button kind="primary" onClick={handleSave} disabled={saveMut.isPending}>
              {saveMut.isPending ? '保存中...' : '保存配置'}
            </Button>
          </div>
        }
      />

      <PageContent size="narrow" className="space-y-4">
        {/* 1. Master Feature Switch */}
        <Card>
          <CardHeader>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <CardTitle>功能总开关</CardTitle>
                <Badge pill tone={enabled ? 'positive' : 'neutral'}>
                  {enabled ? '已开启' : '已关闭（默认）'}
                </Badge>
              </div>
              <CardDescription className="mt-1">
                关闭状态下，所有智能体对话与自动工具调用接口均会被服务端拒绝，确保生产环境零意外调用。
              </CardDescription>
            </div>
            <CardAction>
              <button
                type="button"
                role="switch"
                aria-checked={enabled}
                aria-label="切换智能体总开关"
                onClick={() => setEnabled((v) => !v)}
                className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                  enabled
                    ? 'border-emerald-500/60 bg-emerald-600'
                    : 'border-border bg-surface-recessed'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-sm transition-transform ${
                    enabled ? 'translate-x-5' : 'translate-x-1'
                  }`}
                />
              </button>
            </CardAction>
          </CardHeader>
        </Card>

        {/* 2. LLM Model Settings */}
        <Card>
          <CardHeader>
            <div className="min-w-0">
              <CardTitle>模型接入配置</CardTitle>
              <CardDescription>
                完整支持 OpenAI Chat Completions、OpenAI Responses API 与 Anthropic Messages 协议，兼容 DeepSeek、通义千问、Ollama、vLLM 等服务。
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <FormField label="接口协议">
                <Select value={api} onValueChange={(v) => setApi(v as AgentAPIProtocol)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="openai-completions">OpenAI Chat Completions（通用兼容）</SelectItem>
                    <SelectItem value="openai-responses">OpenAI Responses API</SelectItem>
                    <SelectItem value="anthropic-messages">Anthropic Messages（Claude）</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>

              <FormField label="模型名称">
                <Input
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="例如：gpt-4o / deepseek-chat / claude-sonnet-4-20250514"
                />
              </FormField>
            </div>

            <FormField label="API Base URL">
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={
                  api === 'anthropic-messages'
                    ? 'https://api.anthropic.com/v1'
                    : 'https://api.openai.com/v1'
                }
              />
            </FormField>

            <FormField
              label="API Key"
              hint={
                query.data.hasApiKey && !clearApiKey
                  ? `已保存密钥（${query.data.apiKeyMasked}），留空则保持不变。`
                  : '密钥仅在服务端保存并用于后端发起请求，不会回传给浏览器。'
              }
            >
              <div className="flex items-center gap-2">
                <Input
                  type="password"
                  value={apiKey}
                  onChange={(e) => {
                    setApiKey(e.target.value);
                    if (clearApiKey) setClearApiKey(false);
                  }}
                  placeholder={query.data.hasApiKey ? '输入新密钥以替换，或留空保持不变' : 'sk-...'}
                />
                {query.data.hasApiKey && !clearApiKey && (
                  <Button
                    type="button"
                    kind="secondary"
                    onClick={() => {
                      setClearApiKey(true);
                      setApiKey('');
                    }}
                  >
                    清除密钥
                  </Button>
                )}
              </div>
            </FormField>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <FormField label="最大输出 Tokens">
                <Input
                  type="number"
                  min={256}
                  max={128000}
                  value={maxOutputTokens}
                  onChange={(e) => setMaxOutputTokens(e.target.value)}
                />
              </FormField>
              <FormField label="单次对话最大轮数">
                <Input
                  type="number"
                  min={1}
                  max={100}
                  value={maxTurns}
                  onChange={(e) => setMaxTurns(e.target.value)}
                />
              </FormField>
              <FormField label="思考 / 推理强度">
                <Select value={reasoningEffort} onValueChange={setReasoningEffort}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="off">默认 / 关闭</SelectItem>
                    <SelectItem value="low">低（Low）</SelectItem>
                    <SelectItem value="medium">中（Medium）</SelectItem>
                    <SelectItem value="high">高（High）</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button
                type="button"
                kind="secondary"
                onClick={() => testMut.mutate()}
                disabled={testMut.isPending || !baseUrl.trim() || !model.trim()}
              >
                {testMut.isPending ? '正在测试...' : '测试模型连通性'}
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* 3. Tool Permissions */}
        <Card>
          <CardHeader>
            <div className="min-w-0">
              <CardTitle>智能体工具授权</CardTitle>
              <CardDescription>
                控制智能体在执行任务时允许调用的终端能力。所有工具均严格受当前登录管理员的部门与设备权限隔离。
              </CardDescription>
            </div>
          </CardHeader>
          <CardContent className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface-recessed/50 p-3.5 transition-colors hover:bg-surface-raised-solid">
              <Checkbox checked={allowCua} onCheckedChange={(v) => setAllowCua(Boolean(v))} className="mt-0.5" />
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">CUA 原生桌面控制</div>
                <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  允许通过内嵌 CUA Driver 截屏、点击与输入操作远程桌面
                </div>
              </div>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface-recessed/50 p-3.5 transition-colors hover:bg-surface-raised-solid">
              <Checkbox checked={allowExec} onCheckedChange={(v) => setAllowExec(Boolean(v))} className="mt-0.5" />
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">远程命令执行</div>
                <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  允许在在线终端执行 Shell / PowerShell 诊断与运维命令
                </div>
              </div>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface-recessed/50 p-3.5 transition-colors hover:bg-surface-raised-solid">
              <Checkbox checked={allowFiles} onCheckedChange={(v) => setAllowFiles(Boolean(v))} className="mt-0.5" />
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">远程文件读写</div>
                <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  允许列目录、读取日志与配置文件或写入脚本
                </div>
              </div>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-border bg-surface-recessed/50 p-3.5 transition-colors hover:bg-surface-raised-solid">
              <Checkbox
                checked={allowTelemetry}
                onCheckedChange={(v) => setAllowTelemetry(Boolean(v))}
                className="mt-0.5"
              />
              <div className="min-w-0">
                <div className="text-sm font-medium text-foreground">设备实时性能监控</div>
                <div className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  允许读取终端 CPU、内存、磁盘、网络等实时遥测快照
                </div>
              </div>
            </label>
          </CardContent>
        </Card>

        {/* 4. System Prompt */}
        <Card>
          <CardHeader>
            <div className="min-w-0">
              <CardTitle>系统提示词（System Prompt）</CardTitle>
              <CardDescription>自定义智能体的角色设定与安全操作约束；留空保存将恢复系统默认提示词。</CardDescription>
            </div>
          </CardHeader>
          <CardContent>
            <Textarea
              rows={6}
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              placeholder="输入系统提示词..."
            />
          </CardContent>
        </Card>
      </PageContent>
    </PageShell>
  );
}
