import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { diffDeviceSnapshots, listDeviceSnapshots } from '../../../api/inventory';
import { timeLabel } from '../../../lib/device-format';
import { useSession } from '../../../state/session';
import {
  AlertBanner,
  Badge,
  Button,
  Feedback,
  Icon,
  PendingRows,
  SegmentedControl,
} from '../../ui';
import { FormDialog } from '../FormDialog';
import { SingleSelect } from '../SingleSelect';
import {
  GitHubDiffStat,
  HardwareDiffView,
  fromSnapshotDiffItems,
  type DiffViewMode,
} from './HardwareDiffView';

export interface SnapshotDiffDialogProps {
  deviceId: number;
  deviceName: string;
  onClose(): void;
}

export function SnapshotDiffDialog({
  deviceId,
  deviceName,
  onClose,
}: SnapshotDiffDialogProps) {
  const { session } = useSession();
  const [fromId, setFromId] = useState('');
  const [toId, setToId] = useState('');
  const [onlyChanged, setOnlyChanged] = useState(true);
  const [diffMode, setDiffMode] = useState<DiffViewMode>('split');

  const snapsQ = useQuery({
    queryKey: ['device-snapshots', session?.id, deviceId],
    enabled: Boolean(session && deviceId > 0),
    queryFn: ({ signal }) => listDeviceSnapshots(session!.token, deviceId, 30, signal),
  });

  const snaps = snapsQ.data?.list ?? [];
  const effectiveTo = toId || snaps[0]?.snapshotId || '';
  const effectiveFrom =
    fromId || snaps[Math.min(1, Math.max(0, snaps.length - 1))]?.snapshotId || '';

  const diffQ = useQuery({
    queryKey: ['device-snapshot-diff', session?.id, deviceId, effectiveFrom, effectiveTo],
    enabled: Boolean(session && deviceId > 0 && effectiveFrom && effectiveTo),
    queryFn: ({ signal }) =>
      diffDeviceSnapshots(session!.token, deviceId, effectiveFrom, effectiveTo, signal),
  });

  const options = snaps.map((s) => ({
    value: s.snapshotId,
    label: `${timeLabel(s.collectedAt)} · ${s.snapshotId.slice(0, 12)}${s.isBaseline ? ' (基线)' : ''}${s.hasChanges ? ' [有变更]' : ''}`,
  }));

  const items = (diffQ.data?.items ?? []).filter(
    (it) => !onlyChanged || it.diffType !== 'unchanged',
  );

  return (
    <FormDialog
      title={`双快照硬件对比：${deviceName}`}
      caption="任选两次历史硬件快照，逐项对比主板、CPU、内存、磁盘、显卡、网卡及外设变化。"
      wide
      onClose={onClose}
    >
      <div className="space-y-4 px-5 py-4">
        {snapsQ.isPending ? (
          <PendingRows label="正在加载历史快照列表" />
        ) : snaps.length < 2 ? (
          <AlertBanner tone="info" icon={<Icon name="info" size={14} />}>
            该设备目前仅存有 {snaps.length} 份历史快照，至少需要 2 份快照才能执行跨时间点对比。
          </AlertBanner>
        ) : (
          <>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <SingleSelect
                label="对比基准快照（较早）"
                value={effectiveFrom}
                options={options}
                onValueChange={setFromId}
              />
              <SingleSelect
                label="目标快照（较新）"
                value={effectiveTo}
                options={options}
                onValueChange={setToId}
              />
            </div>

            {diffQ.isPending ? (
              <PendingRows label="正在计算快照差异" />
            ) : diffQ.isError ? (
              <Feedback title="快照对比失败" retry={() => void diffQ.refetch()}>
                {diffQ.error.message}
              </Feedback>
            ) : diffQ.data ? (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <GitHubDiffStat
                      added={diffQ.data.addedCount}
                      modified={diffQ.data.modifiedCount}
                      removed={diffQ.data.removedCount}
                    />
                    <Badge pill tone="neutral">
                      未变化 {diffQ.data.unchangedCount}
                    </Badge>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <SegmentedControl<DiffViewMode>
                      value={diffMode}
                      onChange={setDiffMode}
                      ariaLabel="快照差异模式"
                      options={[
                        { value: 'unified', label: 'Unified' },
                        { value: 'split', label: 'Split' },
                      ]}
                    />
                    <Button type="button" kind="quiet" onClick={() => setOnlyChanged((v) => !v)}>
                      {onlyChanged ? '显示全部项' : '仅看差异项'}
                    </Button>
                  </div>
                </div>

                {items.length === 0 ? (
                  <AlertBanner tone="success" icon={<Icon name="check" size={14} />}>
                    两次快照的硬件与外设配置完全一致，无差异项。
                  </AlertBanner>
                ) : (
                  <div className="max-h-[50vh] overflow-auto rounded-lg border border-border-seam">
                    <HardwareDiffView
                      entries={fromSnapshotDiffItems(items)}
                      mode={diffMode}
                      hunkSummary={`${effectiveFrom.slice(0, 8)} … ${effectiveTo.slice(0, 8)}`}
                    />
                  </div>
                )}
              </div>
            ) : null}
          </>
        )}
      </div>
    </FormDialog>
  );
}
