/* Shared built-in icon catalog (80+ HugeIcons across 6 enterprise categories)
 * used by Location Management, Department Management, Menu Management,
 * Navigation Shell, and Device/Asset Scope Trees.
 */
import { HugeiconsIcon, type IconSvgElement } from '@hugeicons/react';
import {
  Activity01Icon,
  AiBrain01Icon,
  Analytics01Icon,
  Award01Icon,
  BankIcon,
  BatteryFullIcon,
  Book01Icon,
  Briefcase01Icon,
  Bug01Icon,
  Building01Icon,
  Building02Icon,
  Building03Icon,
  Calendar01Icon,
  Camera01Icon,
  ChartLineData01Icon,
  CheckListIcon,
  City01Icon,
  ClipboardIcon,
  Clock01Icon,
  CloudIcon,
  Compass01Icon,
  ComputerIcon,
  ComputerTerminal01Icon,
  ContainerTruck01Icon,
  CpuIcon,
  CrownIcon,
  DashboardSquare01Icon,
  Database01Icon,
  Door01Icon,
  EcoLab01Icon,
  Factory01Icon,
  FavouriteIcon,
  File01Icon,
  Flag01Icon,
  FloorPlanIcon,
  Folder01Icon,
  GlobalIcon,
  GraduationScrollIcon,
  HardDriveIcon,
  HeadphonesIcon,
  HierarchyCircle01Icon,
  Home01Icon,
  Hospital01Icon,
  JusticeScale01Icon,
  Key01Icon,
  LaptopIcon,
  Layers01Icon,
  LinkSquare02Icon,
  Location01Icon,
  LockIcon,
  Mail01Icon,
  Megaphone01Icon,
  MonitorDotIcon,
  NewOfficeIcon,
  Notification01Icon,
  PackageIcon,
  Plug01Icon,
  PrinterIcon,
  RadioIcon,
  ReceiptDollarIcon,
  Rocket01Icon,
  Router01Icon,
  Satellite01Icon,
  School01Icon,
  ServerStack01Icon,
  Settings01Icon,
  Shield01Icon,
  ShieldEnergyIcon,
  ShoppingBag01Icon,
  SmartPhone01Icon,
  SourceCodeIcon,
  StarIcon,
  Store01Icon,
  Tag01Icon,
  ThermometerIcon,
  ToolsIcon,
  UniversityIcon,
  UserGroupIcon,
  Wallet01Icon,
  WarehouseIcon,
  Wifi01Icon,
  Wrench01Icon,
  ZapIcon,
} from '@hugeicons/core-free-icons';

export type IconCategoryId = 'place' | 'org' | 'infra' | 'device' | 'ops' | 'common';

export interface CatalogIconEntry {
  key: string;
  label: string;
  category: IconCategoryId;
  keywords: string[];
  svg: IconSvgElement;
}

export const ICON_CATEGORIES: { id: 'all' | IconCategoryId; label: string; fullLabel: string }[] = [
  { id: 'all', label: '全部', fullLabel: '全部图标' },
  { id: 'place', label: '建筑', fullLabel: '建筑场地' },
  { id: 'org', label: '组织', fullLabel: '组织部门' },
  { id: 'infra', label: '机房', fullLabel: '机房设施' },
  { id: 'device', label: '终端', fullLabel: '终端外设' },
  { id: 'ops', label: '安全', fullLabel: '安全运维' },
  { id: 'common', label: '通用', fullLabel: '通用文档' },
];

export const ICON_CATALOG: readonly CatalogIconEntry[] = [
  // 1. 建筑与场地 (18)
  { key: 'map-pin', label: '点位', category: 'place', keywords: ['位置', '定位', '坐标', 'pin', 'location'], svg: Location01Icon },
  { key: 'city', label: '园区', category: 'place', keywords: ['城市', '园区', '总部', '分部', 'campus', 'city'], svg: City01Icon },
  { key: 'building', label: '大楼', category: 'place', keywords: ['建筑', '楼宇', '写字楼', '大厦', 'building'], svg: Building01Icon },
  { key: 'building-hq', label: '办公楼', category: 'place', keywords: ['公司', '总部', '楼栋', 'tower'], svg: Building02Icon },
  { key: 'building-branch', label: '分部楼', category: 'place', keywords: ['分支', '驻点', '营业部', 'branch'], svg: Building03Icon },
  { key: 'office', label: '办公区', category: 'place', keywords: ['工位', '办公室', '行政区', 'office'], svg: NewOfficeIcon },
  { key: 'floor-plan', label: '楼层', category: 'place', keywords: ['层', '平面图', '分区', 'floor'], svg: FloorPlanIcon },
  { key: 'door', label: '房间', category: 'place', keywords: ['机房', '室', '会议室', '教室', 'room', 'door'], svg: Door01Icon },
  { key: 'compass', label: '区域', category: 'place', keywords: ['片区', '大区', '华东', '华北', 'area', 'region'], svg: Compass01Icon },
  { key: 'home', label: '基地', category: 'place', keywords: ['主页', '中心', '驻地', 'home'], svg: Home01Icon },
  { key: 'factory', label: '厂区', category: 'place', keywords: ['工厂', '车间', '产线', '制造', 'factory'], svg: Factory01Icon },
  { key: 'warehouse', label: '仓库', category: 'place', keywords: ['库房', '物流', '备件库', '仓储', 'warehouse'], svg: WarehouseIcon },
  { key: 'store', label: '门店', category: 'place', keywords: ['网点', '商铺', '零售', '大厅', 'store'], svg: Store01Icon },
  { key: 'bank', label: '营业厅', category: 'place', keywords: ['银行', '金融', '政企', '机构', 'bank'], svg: BankIcon },
  { key: 'hospital', label: '医疗', category: 'place', keywords: ['医院', '诊室', '院区', '卫健', 'hospital'], svg: Hospital01Icon },
  { key: 'school', label: '学校', category: 'place', keywords: ['校园', '教学楼', '教育', 'school'], svg: School01Icon },
  { key: 'university', label: '高校', category: 'place', keywords: ['学院', '研究院', '科研', 'university'], svg: UniversityIcon },
  { key: 'lab', label: '实验室', category: 'place', keywords: ['研发室', '测试间', '科研', 'lab'], svg: EcoLab01Icon },

  // 2. 组织与部门 (14)
  { key: 'hierarchy', label: '组织架构', category: 'org', keywords: ['部门', '架构', '树', '层级', 'dept', 'org'], svg: HierarchyCircle01Icon },
  { key: 'users', label: '团队', category: 'org', keywords: ['用户', '成员', '小组', '人员', 'team', 'users'], svg: UserGroupIcon },
  { key: 'crown', label: '总经办', category: 'org', keywords: ['总部', '管理层', '决策', '领导', 'hq', 'exec'], svg: CrownIcon },
  { key: 'briefcase', label: '业务部', category: 'org', keywords: ['行政', '商务', '运营', '办公', 'business'], svg: Briefcase01Icon },
  { key: 'wallet', label: '财务部', category: 'org', keywords: ['资金', '预算', '会计', '审计', 'finance'], svg: Wallet01Icon },
  { key: 'receipt', label: '采购部', category: 'org', keywords: ['报销', '资产', '票据', '供应链', 'procurement'], svg: ReceiptDollarIcon },
  { key: 'shopping', label: '销售部', category: 'org', keywords: ['商业', '渠道', '电商', '零售', 'sales'], svg: ShoppingBag01Icon },
  { key: 'megaphone', label: '市场部', category: 'org', keywords: ['品牌', '宣传', '推广', '公关', 'marketing'], svg: Megaphone01Icon },
  { key: 'headphones', label: '客服部', category: 'org', keywords: ['售后', '技术支持', '服务台', 'support'], svg: HeadphonesIcon },
  { key: 'scale', label: '法务部', category: 'org', keywords: ['合规', '风控', '合同', '法律', 'legal'], svg: JusticeScale01Icon },
  { key: 'truck', label: '物流部', category: 'org', keywords: ['配送', '运输', '仓储', '车队', 'logistics'], svg: ContainerTruck01Icon },
  { key: 'graduation', label: '培训部', category: 'org', keywords: ['人力', '学院', '教研', '赋能', 'hr', 'training'], svg: GraduationScrollIcon },
  { key: 'award', label: '质检部', category: 'org', keywords: ['品控', '质量', '认证', '荣誉', 'qa'], svg: Award01Icon },
  { key: 'heart', label: '人力行政', category: 'org', keywords: ['人事', '文化', '关怀', '医疗', 'hr'], svg: FavouriteIcon },

  // 3. 机房与基础设施 (16)
  { key: 'server', label: '机柜', category: 'infra', keywords: ['服务器', '机房', '主机', 'rack', 'server'], svg: ServerStack01Icon },
  { key: 'database', label: '数据库', category: 'infra', keywords: ['存储', '数据中心', '数仓', 'db', 'database'], svg: Database01Icon },
  { key: 'cloud', label: '云平台', category: 'infra', keywords: ['云端', '私有云', '公有云', '集群', 'cloud'], svg: CloudIcon },
  { key: 'cpu', label: '算力节点', category: 'infra', keywords: ['处理器', '计算', '芯片', '硬件', 'cpu'], svg: CpuIcon },
  { key: 'hard-drive', label: '存储阵列', category: 'infra', keywords: ['硬盘', '磁盘', 'NAS', 'SAN', 'disk'], svg: HardDriveIcon },
  { key: 'router', label: '网络设备', category: 'infra', keywords: ['路由', '交换机', '网关', '防火墙', 'router', 'switch'], svg: Router01Icon },
  { key: 'wifi', label: '无线网', category: 'infra', keywords: ['WiFi', 'AP', '局域网', '信号', 'wireless'], svg: Wifi01Icon },
  { key: 'signal', label: '通信节点', category: 'infra', keywords: ['集群', '基站', '广播', '在线', 'cluster'], svg: RadioIcon },
  { key: 'globe', label: '站点公网', category: 'infra', keywords: ['互联网', '出口', '域名', '网站', 'globe'], svg: GlobalIcon },
  { key: 'satellite', label: '广域专线', category: 'infra', keywords: ['卫星', '专线', '跨区', '互联', 'wan'], svg: Satellite01Icon },
  { key: 'plug', label: '配电室', category: 'infra', keywords: ['PDU', '插座', '供电', '电力', 'power'], svg: Plug01Icon },
  { key: 'battery', label: 'UPS 备电', category: 'infra', keywords: ['电池', '电源', '蓄电池', 'ups'], svg: BatteryFullIcon },
  { key: 'thermometer', label: '动环温控', category: 'infra', keywords: ['温度', '空调', '精密空调', '传感器', 'env'], svg: ThermometerIcon },
  { key: 'zap', label: '强电高压', category: 'infra', keywords: ['电力', '能源', '快充', '高能', 'energy'], svg: ZapIcon },
  { key: 'layers', label: '虚拟化', category: 'infra', keywords: ['层级', '容器', 'K8s', '集群', 'layers'], svg: Layers01Icon },
  { key: 'package', label: '备品备件', category: 'infra', keywords: ['装箱', '耗材', '物资', '资产包', 'package'], svg: PackageIcon },

  // 4. 终端与外设 (10)
  { key: 'desktop', label: '台式终端', category: 'device', keywords: ['电脑', 'PC', '工作站', '桌面', 'device', 'desktop'], svg: ComputerIcon },
  { key: 'laptop', label: '笔记本', category: 'device', keywords: ['便携', '移动办公', '本子', 'laptop'], svg: LaptopIcon },
  { key: 'monitor', label: '大屏显示', category: 'device', keywords: ['显示器', '展厅', '监控墙', '屏幕', 'monitor'], svg: MonitorDotIcon },
  { key: 'smartphone', label: '移动终端', category: 'device', keywords: ['手机', 'PDA', '手持', '平板', 'mobile'], svg: SmartPhone01Icon },
  { key: 'printer', label: '打印机', category: 'device', keywords: ['文印', '一体机', '复印', '扫描', 'printer'], svg: PrinterIcon },
  { key: 'camera', label: '视频监控', category: 'device', keywords: ['摄像头', '安防', '采集', 'camera'], svg: Camera01Icon },
  { key: 'terminal', label: '终端命令', category: 'device', keywords: ['SSH', 'Shell', '控制台', 'terminal'], svg: ComputerTerminal01Icon },
  { key: 'code', label: '研发部', category: 'device', keywords: ['开发', '代码', '工程', '软件', 'dev', 'code'], svg: SourceCodeIcon },
  { key: 'bug', label: '测试部', category: 'device', keywords: ['缺陷', '测试', '排错', 'QA', 'bug'], svg: Bug01Icon },
  { key: 'ai-brain', label: '智能 AI', category: 'device', keywords: ['算法', '大模型', '数据科学', '智能', 'ai'], svg: AiBrain01Icon },

  // 5. 安全与运维 (10)
  { key: 'shield', label: '安全部', category: 'ops', keywords: ['防护', '网安', '权限', '安全', 'security', 'shield'], svg: Shield01Icon },
  { key: 'shield-energy', label: '风控响应', category: 'ops', keywords: ['应急', 'SOC', '拦截', '守护', 'soc'], svg: ShieldEnergyIcon },
  { key: 'lock', label: '权限管控', category: 'ops', keywords: ['加密', '门禁', '核心区', '保密', 'lock'], svg: LockIcon },
  { key: 'key', label: '密钥凭证', category: 'ops', keywords: ['证书', '令牌', '密码', '鉴权', 'key'], svg: Key01Icon },
  { key: 'wrench', label: '运维部', category: 'ops', keywords: ['维护', '修理', 'IT运维', '保障', 'ops', 'wrench'], svg: Wrench01Icon },
  { key: 'tools', label: '工程工具', category: 'ops', keywords: ['排障', '实施', '现场', '工具箱', 'tools'], svg: ToolsIcon },
  { key: 'settings', label: '系统设置', category: 'ops', keywords: ['配置', '参数', '管理', 'settings'], svg: Settings01Icon },
  { key: 'activity', label: '实时监控', category: 'ops', keywords: ['巡检', '心跳', '健康', '状态', 'monitor'], svg: Activity01Icon },
  { key: 'chart', label: '统计报表', category: 'ops', keywords: ['趋势', '折线', '指标', '数据', 'chart'], svg: ChartLineData01Icon },
  { key: 'analytics', label: '数据分析', category: 'ops', keywords: ['BI', '洞察', '看板', '总览', 'analytics'], svg: Analytics01Icon },

  // 6. 通用与文档 (14)
  { key: 'overview', label: '工作台', category: 'common', keywords: ['仪表盘', '首页', '总览', 'dashboard'], svg: DashboardSquare01Icon },
  { key: 'rows', label: '应用清单', category: 'common', keywords: ['列表', '台账', '明细', 'rows', 'list'], svg: CheckListIcon },
  { key: 'folder', label: '目录', category: 'common', keywords: ['文件夹', '分组', '分类', 'folder'], svg: Folder01Icon },
  { key: 'file', label: '文档', category: 'common', keywords: ['文件', '制度', '档案', 'file'], svg: File01Icon },
  { key: 'clipboard', label: '资产台账', category: 'common', keywords: ['登记', '盘点', '表单', '工单', 'clipboard'], svg: ClipboardIcon },
  { key: 'book', label: '知识库', category: 'common', keywords: ['手册', '规范', '文档库', 'wiki', 'book'], svg: Book01Icon },
  { key: 'calendar', label: '排班日程', category: 'common', keywords: ['值班', '计划', '日历', 'calendar'], svg: Calendar01Icon },
  { key: 'clock', label: '审计记录', category: 'common', keywords: ['历史', '日志', '时间', '定时', 'clock'], svg: Clock01Icon },
  { key: 'bell', label: '告警通知', category: 'common', keywords: ['消息', '提醒', '公告', 'bell'], svg: Notification01Icon },
  { key: 'mail', label: '邮件联系', category: 'common', keywords: ['邮箱', '通信', '收件', 'mail'], svg: Mail01Icon },
  { key: 'tag', label: '标签分类', category: 'common', keywords: ['属性', '分组', '标记', 'tag'], svg: Tag01Icon },
  { key: 'flag', label: '重点项目', category: 'common', keywords: ['里程碑', '目标', '旗帜', 'flag'], svg: Flag01Icon },
  { key: 'rocket', label: '发布部署', category: 'common', keywords: ['上线', '发版', '迭代', 'rocket'], svg: Rocket01Icon },
  { key: 'star', label: '核心重点', category: 'common', keywords: ['收藏', '重要', 'VIP', 'star'], svg: StarIcon },
  { key: 'link', label: '外部入口', category: 'common', keywords: ['链接', '外链', '门户', 'link'], svg: LinkSquare02Icon },
] as const;

const CATALOG_BY_KEY = new Map<string, CatalogIconEntry>(
  ICON_CATALOG.map((entry) => [entry.key, entry]),
);

/** Legacy AntD menu icon names -> catalog keys (full backward compatibility). */
export const LEGACY_ICON_ALIASES: Record<string, string> = {
  DashboardOutlined: 'overview',
  AppstoreOutlined: 'rows',
  ClusterOutlined: 'signal',
  SafetyCertificateOutlined: 'shield',
  LinkOutlined: 'link',
  FolderOutlined: 'folder',
  SettingOutlined: 'settings',
  UserOutlined: 'users',
  DesktopOutlined: 'desktop',
  FileOutlined: 'file',
  BellOutlined: 'bell',
  GlobeOutlined: 'globe',
  // Also map internal UI IconName aliases used by builtin menu routes
  device: 'desktop',
  out: 'link',
  pin: 'map-pin',
  shieldCheck: 'shield',
};

export function resolveCatalogIcon(key?: string | null): CatalogIconEntry | undefined {
  if (!key) return undefined;
  const trimmed = key.trim();
  if (!trimmed) return undefined;
  const canonical = LEGACY_ICON_ALIASES[trimmed] ?? trimmed;
  return CATALOG_BY_KEY.get(canonical);
}

export function isKnownCatalogIcon(key?: string | null): boolean {
  return Boolean(resolveCatalogIcon(key));
}

export function defaultLocationIcon(locationType?: string | null): string {
  switch ((locationType || '').trim().toLowerCase()) {
    case 'campus':
      return 'city';
    case 'building':
      return 'building';
    case 'floor':
      return 'floor-plan';
    case 'room':
      return 'door';
    case 'rack':
      return 'server';
    case 'area':
      return 'compass';
    default:
      return 'map-pin';
  }
}

export function defaultDeptIcon(level?: number): string {
  if (level === 1) return 'hierarchy';
  return 'users';
}

export function CatalogIcon({
  name,
  fallback = 'map-pin',
  size = 15,
  className,
}: {
  name?: string | null;
  fallback?: string;
  size?: number;
  className?: string;
}) {
  const entry = resolveCatalogIcon(name) ?? resolveCatalogIcon(fallback) ?? ICON_CATALOG[0];
  return (
    <HugeiconsIcon
      icon={entry.svg}
      size={size}
      strokeWidth={1.75}
      aria-hidden="true"
      className={className}
    />
  );
}
