import { useId, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { renameDevice } from '../../api/operations';
import { AlertBanner, Icon, Input, appToast } from '../../components/ui';
import { FormField } from '../../components/patterns';
import { AdminDialog, areDraftsDifferent, FormActions } from '../../components/patterns/FormDialog';
import { Failed } from '../../components/patterns/QueryFeedback';

export interface RenameDeviceTarget {
  id: number;
  name: string;
  hostname?: string;
}

export function DeviceRenameDialog({
  device,
  token,
  cancel,
  done,
}: {
  device: RenameDeviceTarget;
  token: string;
  cancel(): void;
  done(nextName: string): void;
}) {
  const inputId = useId();
  const initialName = device.name ?? '';
  const [name, setName] = useState(initialName);
  const [validation, setValidation] = useState('');

  const trimmed = name.trim();
  const initialTrimmed = initialName.trim();
  const unchanged = trimmed === initialTrimmed;

  const mutation = useMutation({
    mutationFn: (nextName: string) => renameDevice(token, device.id, nextName),
    onSuccess: (res) => {
      const saved = res?.name || trimmed;
      appToast.success(`设备名称已更新为「${saved}」`);
      done(saved);
    },
    onError: (err) => {
      appToast.error(err instanceof Error ? err.message : '修改设备名称失败');
    },
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.isPending) return;
    if (!trimmed) {
      setValidation('设备名称不能为空。');
      return;
    }
    if (Array.from(trimmed).length > 128) {
      setValidation('设备名称不能超过 128 个字符。');
      return;
    }
    if (unchanged) {
      cancel();
      return;
    }
    setValidation('');
    mutation.mutate(trimmed);
  }

  return (
    <AdminDialog
      title={`修改设备名称：${device.name || `#${device.id}`}`}
      caption={
        device.hostname
          ? `设备 #${device.id} · 主机名 ${device.hostname}。修改后会同步更新控制台展示及客户端资料版本。`
          : `设备 #${device.id}。修改后会同步更新控制台展示及客户端资料版本。`
      }
      onClose={cancel}
      pending={mutation.isPending}
      dirty={areDraftsDifferent({ name: initialName }, { name })}
    >
      <form className="admin-editor" onSubmit={submit}>
        {validation && (
          <AlertBanner tone="destructive" icon={<Icon name="alert" size={14} />}>
            {validation}
          </AlertBanner>
        )}
        {mutation.error && <Failed error={mutation.error} />}
        <fieldset className="ao-form-grid" disabled={mutation.isPending}>
          <FormField
            label="设备名称"
            htmlFor={inputId}
            required
            hint="支持中英文与常见符号，最多 128 个字符。"
          >
            <Input
              id={inputId}
              data-dialog-focus
              required
              maxLength={128}
              value={name}
              onChange={(event) => {
                setValidation('');
                setName(event.target.value);
              }}
              placeholder="例如：研发中心-1号工作站"
            />
          </FormField>
        </fieldset>
        <FormActions
          saving={mutation.isPending}
          cancel={cancel}
          text="保存名称"
          disabled={!trimmed || unchanged}
        />
      </form>
    </AdminDialog>
  );
}
