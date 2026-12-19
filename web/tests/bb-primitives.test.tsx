import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button, Input, MenuContent, MenuGroup, MenuItem, MenuRadioItem, MenuRoot, MenuTrigger, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../src/components/ui';

describe('BB primitives with the AuroraOps facade', () => {
  it('preserves button form semantics and the established styling selectors', () => {
    const plain = renderToStaticMarkup(<Button kind="quiet" size="icon" aria-label="收起侧栏">−</Button>);
    expect(plain).toMatch(/<button type="button"/);
    expect(plain).toContain('button--quiet');
    expect(plain).toContain('button--icon');
    expect(plain).toContain('aria-label="收起侧栏"');
    const submit = renderToStaticMarkup(<Button kind="primary" type="submit" disabled>保存</Button>);
    expect(submit).toMatch(/<button type="submit"/);
    expect(submit).toContain('button--primary');
    expect(submit).toContain('disabled=""');
  });

  it('keeps a native input and allows caller-provided autocomplete, form name and validation', () => {
    const input = renderToStaticMarkup(<Input id="password" autoComplete="current-password" name="password" type="password" required aria-invalid />);
    expect(input).toMatch(/<input/);
    expect(input).toContain('type="password"');
    expect(input).toContain('autoComplete="current-password"');
    expect(input).toContain('name="password"');
    expect(input).toContain('required=""');
    expect(input).toContain('aria-invalid="true"');
  });

  it('composes available dropdown and select controls with native ARIA trigger semantics', () => {
    const dropdown = renderToStaticMarkup(<MenuRoot>
      <MenuTrigger asChild><Button aria-label="显示选项">菜单</Button></MenuTrigger>
      <MenuContent><MenuItem>个人设置</MenuItem><MenuGroup value="dark"><MenuRadioItem value="dark">深色</MenuRadioItem></MenuGroup></MenuContent>
    </MenuRoot>);
    expect(dropdown).toContain('aria-haspopup="menu"');
    expect(dropdown).toContain('aria-expanded="false"');
    expect(dropdown).toContain('aria-label="显示选项"');
    const select = renderToStaticMarkup(<Select name="status" defaultValue="online">
      <SelectTrigger id="device-status" aria-label="设备状态"><SelectValue placeholder="全部状态" /></SelectTrigger>
      <SelectContent><SelectItem value="online">在线</SelectItem><SelectItem value="offline">离线</SelectItem></SelectContent>
    </Select>);
    expect(select).toContain('role="combobox"');
    expect(select).toContain('aria-expanded="false"');
    expect(select).toContain('aria-label="设备状态"');
  });
});
