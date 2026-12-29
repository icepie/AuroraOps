import type { ProfileFieldItem } from '../../api/enrollment';
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '../../components/ui';
import { FIELD_TYPE_LABELS } from './enrollment-constants';

export interface EnrollmentLivePreviewCardProps {
  fields: ProfileFieldItem[];
  canWriteFields: boolean;
  draftKey: string;
  draftLabel: string;
  draftType: ProfileFieldItem['fieldType'];
  draftRequired: boolean;
  draftConfigJson: string;
}

export function EnrollmentLivePreviewCard({
  fields,
  canWriteFields,
  draftKey,
  draftLabel,
  draftType,
  draftRequired,
  draftConfigJson,
}: EnrollmentLivePreviewCardProps) {
  const enabledFields = fields.filter((f) => f.enabled);
  const hasDraft = Boolean(draftLabel.trim() || draftKey.trim());
  let draftOpts: string[] = [];
  try {
    const parsed = JSON.parse(draftConfigJson || '{}') as { options?: unknown };
    if (Array.isArray(parsed.options)) {
      draftOpts = parsed.options.map((x) => String(x)).filter(Boolean);
    }
  } catch {
    draftOpts = [];
  }

  const previewList: Array<{
    key: string;
    label: string;
    fieldType: ProfileFieldItem['fieldType'];
    required: boolean;
    options: string[];
    isDraft?: boolean;
  }> = enabledFields.map((f) => {
    let opts: string[] = [];
    try {
      const parsed = JSON.parse(f.configJson || '{}') as { options?: unknown };
      if (Array.isArray(parsed.options)) opts = parsed.options.map(String);
    } catch {
      opts = [];
    }
    return {
      key: f.fieldKey,
      label: f.label || f.fieldKey,
      fieldType: f.fieldType,
      required: f.required,
      options: opts,
    };
  });

  if (hasDraft) {
    const normalizedKey = draftKey.trim() || '__draft__';
    const existIdx = previewList.findIndex((x) => x.key === normalizedKey);
    const draftItem = {
      key: normalizedKey,
      label: draftLabel.trim() || draftKey.trim() || '未命名字段',
      fieldType: draftType,
      required: draftRequired,
      options: draftOpts,
      isDraft: true,
    };
    if (existIdx >= 0) {
      previewList[existIdx] = draftItem;
    } else {
      previewList.push(draftItem);
    }
  }

  return (
    <Card className={canWriteFields ? 'xl:col-span-5' : 'xl:col-span-12'}>
      <CardHeader className="border-b border-border-seam">
        <div className="flex items-center justify-between gap-2">
          <CardTitle>客户端登记表单预览</CardTitle>
          <Badge pill tone="info">
            实时预览
          </Badge>
        </div>
        <CardDescription>
          模拟客户端首次接入时终端用户看到的登记表单（含正在编辑的草稿字段）。
        </CardDescription>
      </CardHeader>
      <CardContent className="max-h-[420px] space-y-3 overflow-y-auto pt-4">
        {previewList.length === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">
            暂无已启用登记字段，在左侧填写字段后可在此实时预览效果。
          </p>
        ) : (
          previewList.map((item) => (
            <div
              key={item.key}
              className={`space-y-1.5 rounded-lg border p-2.5 text-xs ${
                item.isDraft
                  ? 'border-primary/60 bg-primary/[0.04]'
                  : 'border-border-seam bg-surface-recessed/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium text-foreground">
                  {item.label}
                  {item.required && <span className="ml-0.5 text-destructive">*</span>}
                </span>
                <span className="flex items-center gap-1">
                  {item.isDraft && (
                    <Badge pill tone="info">
                      草稿
                    </Badge>
                  )}
                  <Badge pill tone="neutral">
                    {FIELD_TYPE_LABELS[item.fieldType] ?? item.fieldType}
                  </Badge>
                </span>
              </div>
              {item.fieldType === 'long_text' || item.fieldType === 'richtext' ? (
                <div className="h-14 rounded-md border border-border-seam bg-background px-2.5 py-1.5 text-[11px] text-muted-foreground">
                  请输入{item.label}…
                </div>
              ) : item.fieldType === 'single_select' ? (
                <div className="flex h-8 items-center justify-between rounded-md border border-border-seam bg-background px-2.5 text-[11px] text-muted-foreground">
                  <span>
                    {item.options[0]
                      ? `请选择（如：${item.options.slice(0, 3).join(' / ')}）`
                      : '请选择…'}
                  </span>
                  <span>▾</span>
                </div>
              ) : item.fieldType === 'multi_select' ? (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {(item.options.length > 0 ? item.options : ['选项 1', '选项 2']).map((opt) => (
                    <span
                      key={opt}
                      className="inline-flex items-center gap-1 rounded border border-border-seam bg-background px-2 py-0.5 text-[11px] text-muted-foreground"
                    >
                      <span className="size-2.5 rounded-xs border border-border-strong" />
                      {opt}
                    </span>
                  ))}
                </div>
              ) : item.fieldType === 'region' ? (
                <div className="grid grid-cols-2 gap-2">
                  <div className="flex h-8 items-center justify-between rounded-md border border-border-seam bg-background px-2 text-[11px] text-muted-foreground">
                    <span>选择省份</span>
                    <span>▾</span>
                  </div>
                  <div className="flex h-8 items-center justify-between rounded-md border border-border-seam bg-background px-2 text-[11px] text-muted-foreground">
                    <span>选择城市</span>
                    <span>▾</span>
                  </div>
                </div>
              ) : item.fieldType === 'image' ? (
                <div className="flex h-16 items-center justify-center rounded-md border border-dashed border-border-strong bg-background text-[11px] text-muted-foreground">
                  点击或拖拽上传图片
                </div>
              ) : (
                <div className="flex h-8 items-center rounded-md border border-border-seam bg-background px-2.5 text-[11px] text-muted-foreground">
                  {item.fieldType === 'integer' || item.fieldType === 'decimal'
                    ? '请输入数值…'
                    : `请输入${item.label}…`}
                </div>
              )}
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
