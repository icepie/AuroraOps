import { useMemo, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { OsIcon } from '../../components/bb/os-icon';
import { SingleSelect } from '../../components/patterns';
import { appToast, Badge, Button, Checkbox, Input } from '../../components/ui';
import { AdminDialog, FormActions } from '../admin/AdminDialog';
import { sendChatMessage, type ConversationSummary } from './api';

function normOS(osName?: string): string {
  const s = (osName ?? '').toLowerCase();
  if (s.includes('win')) return 'windows';
  if (s.includes('mac') || s.includes('darwin')) return 'macos';
  return 'linux';
}

export function BroadcastNoticeDialog({
  token,
  conversations,
  onClose,
  onSent,
}: {
  token: string;
  conversations: ConversationSummary[];
  onClose(): void;
  onSent(): void;
}) {
  const [selectedIds, setSelectedIds] = useState<number[]>(() =>
    conversations.filter((c) => c.online).map((c) => c.deviceId),
  );
  const [search, setSearch] = useState('');
  const [osFilter, setOsFilter] = useState('all');
  const [onlineFilter, setOnlineFilter] = useState('all');
  const [level, setLevel] = useState<'info' | 'warning' | 'urgent'>('info');
  const [requireAck, setRequireAck] = useState(false);
  const [content, setContent] = useState('');

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return conversations.filter((c) => {
      if (osFilter !== 'all' && normOS(c.osName) !== osFilter) return false;
      if (onlineFilter === 'online' && !c.online) return false;
      if (onlineFilter === 'offline' && c.online) return false;
      if (q && !`${c.deviceName} ${c.hostname} ${c.ip}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [conversations, search, osFilter, onlineFilter]);

  const mutation = useMutation({
    mutationFn: async () => {
      if (selectedIds.length === 0) throw new Error('请至少选择一台目标设备');
      if (!content.trim()) throw new Error('请输入要下发的通知内容');
      return sendChatMessage(token, {
        deviceIds: selectedIds,
        content: content.trim(),
        level,
        requireAck,
      });
    },
    onSuccess: (res) => {
      const count = res?.list?.length ?? selectedIds.length;
      appToast.success(`已向 ${count} 台设备下发通知（离线设备将在上线后自动收到）`);
      onSent();
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '批量发送通知失败');
    },
  });

  const toggle = (id: number) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!mutation.isPending) mutation.mutate();
  };

  return (
    <AdminDialog
      title="批量下发通知"
      caption="向多台受管终端同步推送系统通知；在线设备实时弹窗，离线设备自动排队待上线投递。"
      onClose={onClose}
      pending={mutation.isPending}
    >
      <form className="admin-editor space-y-3" onSubmit={handleSubmit}>
        <div className="grid gap-2 sm:grid-cols-3">
          <SingleSelect
            id="bc-os"
            label="操作系统"
            value={osFilter}
            options={[
              { value: 'all', label: '全部系统' },
              { value: 'windows', label: 'Windows' },
              { value: 'linux', label: 'Linux / 信创' },
              { value: 'macos', label: 'macOS' },
            ]}
            onValueChange={(v) => setOsFilter(String(v))}
          />
          <SingleSelect
            id="bc-online"
            label="在线状态"
            value={onlineFilter}
            options={[
              { value: 'all', label: '全部状态' },
              { value: 'online', label: '仅在线' },
              { value: 'offline', label: '仅离线' },
            ]}
            onValueChange={(v) => setOnlineFilter(String(v))}
          />
          <SingleSelect
            id="bc-level"
            label="通知级别"
            value={level}
            options={[
              { value: 'info', label: '普通通知' },
              { value: 'warning', label: '重要提醒' },
              { value: 'urgent', label: '紧急告警' },
            ]}
            onValueChange={(v) => setLevel(v as 'info' | 'warning' | 'urgent')}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="筛选设备名、主机名或 IP…"
            className="h-8 flex-1 text-xs"
          />
          <div className="flex items-center gap-1">
            <Button
              type="button"
              kind="quiet"
              className="h-7 px-2 text-xs"
              onClick={() => setSelectedIds(filtered.filter((c) => c.online).map((c) => c.deviceId))}
            >
              全选在线
            </Button>
            <Button
              type="button"
              kind="quiet"
              className="h-7 px-2 text-xs"
              onClick={() => setSelectedIds(filtered.map((c) => c.deviceId))}
            >
              全选含离线
            </Button>
            <Button
              type="button"
              kind="quiet"
              className="h-7 px-2 text-xs"
              onClick={() => setSelectedIds([])}
            >
              清空 ({selectedIds.length})
            </Button>
          </div>
        </div>

        <div className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-border-seam p-1.5">
          {filtered.map((c) => {
            const checked = selectedIds.includes(c.deviceId);
            return (
              <button
                key={c.deviceId}
                type="button"
                onClick={() => toggle(c.deviceId)}
                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded px-2 py-1.5 text-left text-xs ${
                  checked ? 'bg-primary/10 text-foreground' : 'hover:bg-state-hover'
                }`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  <Checkbox checked={checked} />
                  <OsIcon osName={c.osName} className="size-3.5 shrink-0" />
                  <span className="truncate font-medium">{c.deviceName}</span>
                  <span className="truncate font-mono text-[11px] text-muted-foreground">
                    {c.ip || c.hostname}
                  </span>
                </span>
                <Badge pill tone={c.online ? 'positive' : 'warning'}>
                  {c.online ? '在线' : '离线排队'}
                </Badge>
              </button>
            );
          })}
          {filtered.length === 0 && (
            <p className="py-4 text-center text-xs text-muted-foreground">无匹配设备</p>
          )}
        </div>

        <textarea
          rows={4}
          value={content}
          onChange={(e) => setContent(e.target.value)}
          placeholder="输入要批量下发的通知正文…"
          required
          className="w-full rounded-md border border-border bg-card px-3 py-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
        />

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={requireAck} onCheckedChange={(v) => setRequireAck(Boolean(v))} />
          <span>要求终端用户确认已读</span>
        </label>

        <FormActions
          saving={mutation.isPending}
          cancel={onClose}
          text={`群发给 ${selectedIds.length} 台设备`}
          disabled={selectedIds.length === 0 || !content.trim()}
        />
      </form>
    </AdminDialog>
  );
}
