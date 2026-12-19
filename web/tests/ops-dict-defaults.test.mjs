import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getOperationsDictDefault } from '../src/enums/opsDictDefaults.ts';

test('fixed operations selectors preserve the backend/legacy contract values', () => {
  for (const [type, expected] of [
    ['sys_normal_disable', [1, 2]],
    ['sys_menu_types', [1, 2, 3]],
    ['sys_menu_component', ['LAYOUT', 'ParentLayout', 'IFRAME']],
    ['sys_switch', [1, 2]],
    ['sys_user_sex', [1, 2, 3]],
    ['deptType', ['company', 'tenant', 'merchant', 'user']],
  ]) {
    assert.deepEqual(
      getOperationsDictDefault(type).map((item) => item.value),
      expected
    );
  }
});

test('unsupported dictionaries stay empty and built-in options cannot be mutated by callers', () => {
  assert.deepEqual(getOperationsDictDefault('adminPostOption'), []);
  assert.deepEqual(getOperationsDictDefault('constructor'), []);
  getOperationsDictDefault('sys_normal_disable')[0].value = 9;
  assert.equal(getOperationsDictDefault('sys_normal_disable')[0].value, 1);
});
