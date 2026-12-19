import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { getDevices } from '../../api/operations';
import { Icon } from '../../components/ui';
import { useAccess } from '../../state/access';
import { useSession } from '../../state/session';

export function DashboardPage() {
  const { navigation, canRoute } = useAccess();
  const { session } = useSession();
  const canSeeDevices = canRoute('devices');
  const filters = { name: '', status: '' as const, groupId: '', page: 1, pageSize: 10 };
  const devices = useQuery({
    queryKey: ['devices', session?.id, filters],
    queryFn: ({ signal }) => getDevices(session!.token, filters, signal),
    enabled: Boolean(session && canSeeDevices),
  });
  const links = navigation.filter((item) => item.path !== '/dashboard');

  return <div className="page admin-dashboard">
    <div className="page-heading"><div className="heading-title"><h1>运维总览</h1></div></div>
    <div className="admin-dashboard-content">
      {canSeeDevices && <section className="panel admin-dashboard-panel" aria-labelledby="dashboard-assets">
        <h2 id="dashboard-assets"><Icon name="device" />设备概况</h2>
        <dl><dt>已登记设备</dt><dd aria-live="polite">{devices.isPending ? '加载中…' : devices.isError ? '暂不可用' :
          (typeof devices.data?.totalCount === 'number' ? devices.data.totalCount.toLocaleString('zh-CN') : '暂不可用')}</dd></dl>
        <Link to="/devices">查看设备管理 <Icon name="next" size={13} /></Link>
      </section>}
      <section className="panel admin-dashboard-panel" aria-labelledby="dashboard-entrypoints">
        <h2 id="dashboard-entrypoints"><Icon name="overview" />管理入口</h2>
        {links.length === 0 ? <p>当前账号没有其他可访问的管理模块。</p> :
          <ul>{links.map((item) => <li key={item.path}><Link to={item.path}>{item.title}<Icon name="next" size={13} /></Link></li>)}</ul>}
      </section>
    </div>
  </div>;
}
