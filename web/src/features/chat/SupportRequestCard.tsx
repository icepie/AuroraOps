import { Markdown } from '../../components/rich/markdown';
import { Badge, Button, Icon } from '../../components/ui';
import type { ChatMessage } from './api';

export interface SupportRequestCardProps {
  message: ChatMessage;
  onAction: (message: ChatMessage, action: 'accept' | 'reject' | 'complete') => void;
}

export function SupportRequestCard({ message: m, onAction }: SupportRequestCardProps) {
  return (
    <div className="w-full max-w-md rounded-xl border border-border-seam bg-card p-3.5 shadow-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
          <Icon
            name={m.supportKind === 'terminal' ? 'terminal' : 'device'}
            size={14}
            className="text-primary"
          />
          <span>申请{m.supportKind === 'terminal' ? '终端排查' : '远程桌面协助'}</span>
        </div>
        <Badge
          tone={
            m.supportStatus === 'pending'
              ? 'warning'
              : m.supportStatus === 'accepted' || m.supportStatus === 'completed'
                ? 'positive'
                : 'neutral'
          }
        >
          {m.supportStatus === 'pending'
            ? '待处理'
            : m.supportStatus === 'accepted'
              ? `已接入 (${m.handlerName || '管理员'})`
              : m.supportStatus === 'rejected'
                ? '已婉拒'
                : m.supportStatus === 'cancelled'
                  ? '终端已取消'
                  : '已完成'}
        </Badge>
      </div>
      {m.content && <Markdown text={m.content} className="mt-2 text-xs" />}
      {m.supportStatus === 'pending' && (
        <div className="mt-3 flex items-center gap-2">
          <Button kind="primary" onClick={() => onAction(m, 'accept')}>
            立即接入
          </Button>
          <Button kind="quiet" onClick={() => onAction(m, 'reject')}>
            婉拒
          </Button>
        </div>
      )}
      {m.supportStatus === 'accepted' && (
        <div className="mt-3 flex items-center gap-2">
          <Button kind="secondary" onClick={() => onAction(m, 'complete')}>
            标记已完成
          </Button>
        </div>
      )}
    </div>
  );
}
