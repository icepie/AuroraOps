import type { DictOptions, Option } from '@/store/modules/dict';

function option(value: Option['value'], label: string, listClass: Option['listClass'] = 'default') {
  return { key: value, value, label, listClass, extra: null };
}

// Fixed enums carried over from the legacy SQLite seed (and deptType enum).
// These values are part of the current forms' API contract, not sample records.
const defaults: Readonly<DictOptions> = {
  sys_normal_disable: [option(1, '正常', 'success'), option(2, '停用', 'warning')],
  sys_switch: [option(1, '开启', 'info'), option(2, '关闭', 'warning')],
  sys_user_sex: [
    option(1, '男', 'success'),
    option(2, '女', 'warning'),
    option(3, '保密', 'error'),
  ],
  sys_menu_types: [
    option(1, '目录', 'success'),
    option(2, '菜单', 'primary'),
    option(3, '按钮', 'info'),
  ],
  sys_menu_component: [
    option('LAYOUT', '主目录'),
    option('ParentLayout', '子目录'),
    option('IFRAME', '内嵌链接'),
  ],
  deptType: [
    option('company', '公司', 'success'),
    option('tenant', '租户', 'error'),
    option('merchant', '商户', 'info'),
    option('user', '用户', 'warning'),
  ],
};

export function getOperationsDictDefault(type: string): Option[] {
  if (!Object.prototype.hasOwnProperty.call(defaults, type)) {
    return [];
  }
  return defaults[type].map((entry) => ({ ...entry }));
}
