import { useTranslation } from 'react-i18next';
import { getCurrentLocale, setLocale, type Locale } from './index';
import {
  Button,
  Icon,
  MenuContent,
  MenuGroup,
  MenuLabel,
  MenuRadioItem,
  MenuRoot,
  MenuTrigger,
  Tooltip,
  cn,
} from '../components/ui';

export interface LocaleSwitchProps {
  compact?: boolean;
  className?: string;
}

export function LocaleSwitch({ compact = false, className }: LocaleSwitchProps) {
  const { t, i18n } = useTranslation('common');
  const current: Locale = i18n.language === 'en-US' ? 'en-US' : getCurrentLocale();

  return (
    <MenuRoot modal={false}>
      <Tooltip label={t('locale.switchTo')}>
        <MenuTrigger asChild>
          <Button
            kind="quiet"
            size={compact ? 'icon' : 'standard'}
            aria-label={t('locale.switchTo')}
            className={cn(!compact && 'h-8 px-2 text-xs', className)}
          >
            <Icon name="globe" size={15} />
            {!compact && <span className="font-mono text-[11px]">{current === 'en-US' ? 'EN' : '中'}</span>}
          </Button>
        </MenuTrigger>
      </Tooltip>
      <MenuContent align="end">
        <MenuLabel className="menu-label">{t('locale.label')}</MenuLabel>
        <MenuGroup
          value={current}
          onValueChange={(value) => {
            if (value === 'zh-CN' || value === 'en-US') {
              void setLocale(value);
            }
          }}
        >
          <MenuRadioItem value="zh-CN">{t('locale.zhCN')}</MenuRadioItem>
          <MenuRadioItem value="en-US">{t('locale.enUS')}</MenuRadioItem>
        </MenuGroup>
      </MenuContent>
    </MenuRoot>
  );
}
