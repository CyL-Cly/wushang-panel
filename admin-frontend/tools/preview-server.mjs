// 任务管理器交互原型预览服务（仅预览用，不参与构建与部署）
//   node tools/preview-server.mjs            → http://127.0.0.1:4188/
// 作用：托管 admin-frontend/dist（base=/dashboard），并用本地模拟数据提供
//   /api/v1/profile、/api/v1/setting、/api/v1/server、/api/v2/* 与任务管理器 WebSocket。
// 不连接真实设备，也不改动任何业务代码。
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import path from "node:path"
import { fileURLToPath } from "node:url"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist")
const PORT = Number(process.env.PORT || 4188)
const HOST = process.env.HOST || "127.0.0.1"
const SESSION = "preview-" + Date.now().toString(36)
const BOOT = Date.now() - 2 * 3600 * 1000 - 40 * 60 * 1000
const MEM_TOTAL = 33_100_000_000

const rnd = (a, b) => a + Math.random() * (b - a)
const clamp = (v, a, b) => Math.min(b, Math.max(a, v))
const walk = (v, step, a, b) => clamp(v + (Math.random() - 0.5) * step, a, b)

/* ───────── 模拟数据 ───────── */
const procTemplates = [
    ["Microsoft Edge", "msedge.exe", "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe", 6, 22, 620e6],
    ["Google Chrome", "chrome.exe", "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", 8, 26, 540e6],
    ["Microsoft Edge WebView2", "msedgewebview2.exe", "C:\\Program Files (x86)\\Microsoft\\EdgeWebView\\Application\\msedgewebview2.exe", 11, 14, 380e6],
    ["微信", "WeChat.exe", "D:\\Program Files\\Tencent\\WeChat\\WeChat.exe", 4, 9, 420e6],
    ["QQ", "QQ.exe", "D:\\Program Files\\Tencent\\QQNT\\QQ.exe", 3, 6, 310e6],
    ["Visual Studio Code", "Code.exe", "D:\\Users\\NULL\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe", 6, 18, 460e6],
    ["豆包", "Doubao.exe", "D:\\Users\\NULL\\AppData\\Local\\Doubao\\Doubao.exe", 5, 12, 350e6],
    ["网易云音乐", "cloudmusic.exe", "D:\\Program Files\\Netease\\CloudMusic\\cloudmusic.exe", 4, 7, 260e6],
    ["WPS Office", "wps.exe", "D:\\Program Files\\Kingsoft\\WPS Office\\wps.exe", 5, 5, 230e6],
    ["Windows 资源管理器", "explorer.exe", "C:\\Windows\\explorer.exe", 1, 2, 180e6],
    ["任务管理器", "Taskmgr.exe", "C:\\Windows\\System32\\Taskmgr.exe", 1, 3, 120e6],
    ["服务主机", "svchost.exe", "C:\\Windows\\System32\\svchost.exe", 34, 1.5, 26e6],
    ["桌面窗口管理器", "dwm.exe", "C:\\Windows\\System32\\dwm.exe", 1, 4, 150e6],
    ["系统", "System", "C:\\Windows\\System32\\ntoskrnl.exe", 1, 1, 2e6, true],
    ["注册表", "Registry", "", 1, 0.3, 40e6, true],
    ["内存压缩", "MemCompression", "", 1, 0.8, 900e6, true],
    ["Windows 安全中心", "SecurityHealthHost.exe", "C:\\Windows\\System32\\SecurityHealthHost.exe", 2, 1, 40e6],
    ["Microsoft Defender 防病毒", "MsMpEng.exe", "C:\\Program Files\\Windows Defender\\MsMpEng.exe", 1, 3, 210e6],
    ["输入法", "ChsIME.exe", "C:\\Windows\\System32\\ChsIME.exe", 1, 0.6, 60e6],
    ["NVIDIA Container", "nvcontainer.exe", "C:\\Program Files\\NVIDIA Corporation\\NvContainer\\nvcontainer.exe", 3, 0.8, 55e6],
    ["Intel 显卡控制中心", "IGCC.exe", "C:\\Program Files\\Intel\\Intel Graphics Command Center\\IGCC.exe", 2, 0.5, 70e6],
    ["Windows 终端", "WindowsTerminal.exe", "C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal\\WindowsTerminal.exe", 1, 2, 90e6],
    ["PowerShell", "pwsh.exe", "C:\\Program Files\\PowerShell\\7\\pwsh.exe", 1, 1.5, 80e6],
    ["Node.js", "node.exe", "D:\\app\\nodejs\\node.exe", 3, 6, 160e6],
    ["搜索索引器", "SearchIndexer.exe", "C:\\Windows\\System32\\SearchIndexer.exe", 1, 2, 110e6],
    ["打印后台处理程序", "spoolsv.exe", "C:\\Windows\\System32\\spoolsv.exe", 1, 0.4, 30e6],
    ["OneDrive", "OneDrive.exe", "C:\\Users\\NULL\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe", 1, 1, 100e6],
]
const USER = "DESKTOP-DGHQAGM\\NULL"
let pidSeed = 1300
const procs = []
for (const [name, exe, p, count, cpuMax, mem, locked] of procTemplates) {
    for (let i = 0; i < count; i++) {
        const pid = (pidSeed += Math.floor(rnd(3, 37)))
        procs.push({
            key: String(pid),
            pid,
            ppid: name === "系统" ? 0 : 4,
            name,
            exe,
            path: p,
            user: ["系统", "注册表", "内存压缩", "服务主机", "桌面窗口管理器"].includes(name)
                ? "NT AUTHORITY\\SYSTEM"
                : USER,
            cpuMax,
            cpu: rnd(0, cpuMax * 0.6),
            memory: mem * rnd(0.6, 1.4),
            threads: Math.floor(rnd(8, 140)),
            handles: Math.floor(rnd(200, 9000)),
            read: 0,
            write: 0,
            started: Math.floor((BOOT + rnd(0, 7000) * 1000) / 1000),
            locked: !!locked,
        })
    }
}
const serviceTemplates = [
    ["Windows Update", "wuauserv", "启用检测、下载和安装 Windows 更新", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["Windows 事件日志", "EventLog", "此服务管理事件和事件日志", "auto", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["DHCP 客户端", "Dhcp", "为此计算机注册并更新 IP 地址和 DNS 记录", "auto", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["DNS 客户端", "Dnscache", "DNS 客户端服务缓存 DNS 名称并注册此计算机的完整计算机名", "auto", "running", "NT AUTHORITY\\NETWORK SERVICE"],
    ["Print Spooler", "Spooler", "将文件加载到内存中以便稍后打印", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["Microsoft Defender 防病毒服务", "WinDefend", "帮助保护用户免受恶意软件侵害", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["后台智能传输服务", "BITS", "在空闲时传输文件并使用闲置带宽", "delayed", "running", "NT AUTHORITY\\SYSTEM"],
    ["Windows Defender 防火墙", "mpssvc", "Windows Defender 防火墙通过阻止未经授权的访问来帮助保护计算机", "auto", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["网络连接", "Netman", "管理网络和拨号连接对象", "manual", "running", "NT AUTHORITY\\SYSTEM"],
    ["远程过程调用 (RPC)", "RpcSs", "RPCSS 服务是 COM 和 DCOM 服务器的服务控制管理器", "auto", "running", "NT AUTHORITY\\NETWORK SERVICE"],
    ["安全中心", "wscsvc", "监视 Windows 安全中心设置", "delayed", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["任务计划程序", "Schedule", "使用户能够在此计算机上配置和计划自动任务", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["系统事件通知服务", "SENS", "监视系统事件并向订户通知这些事件", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["用户配置文件服务", "ProfSvc", "此服务负责加载和卸载用户配置文件", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["Windows 推送通知系统", "WpnService", "托管 Windows 推送通知服务的连接和会话", "delayed", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["Windows 时间", "W32Time", "维护网络上所有客户端和服务器上的日期和时间同步", "auto", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["网络位置感知", "NlaSvc", "收集网络配置和位置信息", "auto", "running", "NT AUTHORITY\\NETWORK SERVICE"],
    ["IP 辅助", "iphlpsvc", "提供 IPv6 转换技术", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["TCP/IP NetBIOS 帮助程序", "lmhosts", "提供对 TCP/IP 上的 NetBIOS 的支持", "manual", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["加密服务", "CryptSvc", "提供密钥管理服务", "auto", "running", "NT AUTHORITY\\NETWORK SERVICE"],
    ["Windows 音频", "Audiosrv", "管理基于 Windows 的音频设备", "auto", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["蓝牙支持服务", "bthserv", "蓝牙设备支持", "manual", "stopped", "NT AUTHORITY\\LOCAL SERVICE"],
    ["Windows 许可证管理器", "LicenseManager", "提供 Windows 许可证和 Microsoft Store 支持", "manual", "stopped", "NT AUTHORITY\\LOCAL SERVICE"],
    ["Xbox 配件管理服务", "XboxGipSvc", "管理 Xbox 配件", "manual", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["远程注册表", "RemoteRegistry", "允许远程用户修改此计算机上的注册表设置", "disabled", "stopped", "NT AUTHORITY\\LOCAL SERVICE"],
    ["Windows 相机服务", "FrameServer", "启用多个客户端访问视频捕获设备", "manual", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["Windows 错误报告服务", "WerSvc", "允许在程序停止工作或停止响应时报告错误", "manual", "running", "NT AUTHORITY\\LOCAL SERVICE"],
    ["Windows 图像采集 (WIA)", "StiSvc", "为图像采集设备提供图像采集服务", "manual", "stopped", "NT AUTHORITY\\LOCAL SERVICE"],
    ["卷影复制", "VSS", "管理并执行用于备份和还原的卷影副本", "manual", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["Windows 备份", "SDRSVC", "提供 Windows 备份功能", "manual", "stopped", "NT AUTHORITY\\LOCAL SERVICE"],
    ["Windows Search", "WSearch", "为文件、电子邮件和其他内容提供内容索引和属性缓存", "delayed", "running", "NT AUTHORITY\\SYSTEM"],
    ["Microsoft Store 安装服务", "InstallService", "为 Microsoft Store 提供基础结构支持", "manual", "running", "NT AUTHORITY\\SYSTEM"],
    ["NVIDIA Display Container LS", "NVDisplay.ContainerLocalSystem", "NVIDIA 显卡驱动的容器服务", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["Intel 显卡服务", "IntelGraphicsControlPanel", "Intel 显卡控制中心后台服务", "auto", "running", "NT AUTHORITY\\SYSTEM"],
    ["Windows 沙盒", "CExecSvc", "为 Windows 沙盒提供执行环境", "manual", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["Hyper-V 虚拟机管理", "vmms", "为虚拟机提供管理服务", "manual", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["OpenSSH SSH Server", "sshd", "提供 Secure Shell (SSH) 远程访问", "disabled", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["打印工作流服务", "PrintWorkflowUserSvc", "为打印工作流提供支持", "manual", "stopped", "NT AUTHORITY\\SYSTEM"],
    ["Windows 推送通知用户服务", "WpnUserService", "托管用户会话的推送通知", "auto", "running", USER],
    ["剪贴板用户服务", "cbdhsvc", "为剪贴板历史记录提供支持", "auto", "running", USER],
    ["系统代理服务", "SystemProxy", "管理系统代理配置", "auto", "running", "NT AUTHORITY\\SYSTEM"],
]
const startupTemplates = [
    ["Microsoft Teams", "Run", "enabled", "logon", USER],
    ["微信", "Run", "enabled", "logon", USER],
    ["网易云音乐", "Run", "disabled", "logon", USER],
    ["豆包", "Run", "enabled", "logon", USER],
    ["Steam", "Run", "enabled", "logon", USER],
    ["OneDrive", "Run", "enabled", "logon", USER],
    ["Google Chrome", "Startup", "enabled", "logon", USER],
    ["WPS Office", "Startup", "disabled", "logon", USER],
    ["Microsoft Edge", "Startup", "enabled", "logon", USER],
    ["NVIDIA 显卡设置", "Startup", "enabled", "logon", USER],
    ["Intel 显卡控制中心", "Startup", "disabled", "logon", USER],
    ["Windows 安全通知", "Task Scheduler", "enabled", "logon", "NT AUTHORITY\\SYSTEM"],
    ["Microsoft Edge 更新", "Task Scheduler", "enabled", "boot", "NT AUTHORITY\\SYSTEM"],
    ["Google 更新", "Task Scheduler", "registered", "boot", "NT AUTHORITY\\SYSTEM"],
    ["Adobe 更新程序", "Task Scheduler", "disabled", "logon", USER],
    ["NVIDIA Display Container", "SCM", "enabled", "boot", "NT AUTHORITY\\SYSTEM"],
    ["Intel 显卡服务", "SCM", "enabled", "boot", "NT AUTHORITY\\SYSTEM"],
    ["Windows 时间同步", "SCM", "enabled", "boot", "NT AUTHORITY\\LOCAL SERVICE"],
    ["后台智能传输服务", "SCM", "enabled", "boot", "NT AUTHORITY\\SYSTEM"],
    ["远程注册表", "SCM", "disabled", "boot", "NT AUTHORITY\\LOCAL SERVICE"],
]
const netHosts = [
    ["104.18.32.7", 443],
    ["142.250.196.110", 443],
    ["13.107.42.14", 443],
    ["223.5.5.5", 443],
    ["120.232.145.201", 8080],
    ["47.96.140.18", 443],
    ["101.89.32.10", 443],
    ["180.163.28.55", 443],
]
const conns = []
for (const p of procs.slice(0, 46)) {
    const n = Math.random() < 0.7 ? 1 : 2
    for (let i = 0; i < n; i++) {
        const [host, port] = netHosts[Math.floor(rnd(0, netHosts.length))]
        conns.push({
            key: `${p.pid}-${i}`,
            pid: p.pid,
            name: p.name,
            protocol: Math.random() < 0.85 ? "TCP" : "UDP",
            family: Math.random() < 0.8 ? "IPv4" : "IPv6",
            local: Math.random() < 0.5 ? "192.168.1.23" : "127.0.0.1",
            remote: Math.random() < 0.25 ? "127.0.0.1" : host,
            port: Math.floor(rnd(40000, 65000)),
            remotePort: port,
            status:
                Math.random() < 0.3
                    ? "LISTEN"
                    : ["ESTABLISHED", "ESTABLISHED", "ESTABLISHED", "TIME_WAIT", "CLOSE_WAIT"][
                          Math.floor(rnd(0, 5))
                      ],
            first: Math.floor((BOOT + rnd(0, 6000) * 1000) / 1000),
        })
    }
}
const state = {
    cpu: 12,
    kernel: 4,
    mhz: 2460,
    memory: 15.4e9,
    cached: 14.2e9,
    commit: 21.6e9,
    read: 1.2e6,
    write: 3.4e6,
    busy: 6,
    rx: 2.4e6,
    tx: 5.1e5,
    gpu: 21,
    gpuTemp: 51,
    temp: 46,
    power: 9.4,
}
const cores = Array.from({ length: 16 }, () => rnd(3, 30))

function performanceTable(at, revision) {
    state.cpu = walk(state.cpu, 9, 2, 96)
    state.kernel = state.cpu * rnd(0.25, 0.5)
    state.mhz = walk(state.mhz, 120, 1800, 4200)
    state.memory = walk(state.memory, 3e8, 6e9, 30e9)
    state.cached = walk(state.cached, 2e8, 4e9, 24e9)
    state.commit = walk(state.commit, 2e8, 8e9, 30e9)
    state.read = walk(state.read, 4e6, 0, 9e7)
    state.write = walk(state.write, 6e6, 0, 1.2e8)
    state.busy = walk(state.busy, 10, 0, 100)
    state.rx = walk(state.rx, 3e6, 2e4, 6e7)
    state.tx = walk(state.tx, 1.5e6, 1e4, 3e7)
    state.gpu = walk(state.gpu, 8, 1, 99)
    state.gpuTemp = walk(state.gpuTemp, 2, 36, 86)
    state.temp = walk(state.temp, 1.5, 34, 92)
    state.power = walk(state.power, 2, 3, 45)
    const threads = procs.reduce((s, p) => s + p.threads, 0),
        handles = procs.reduce((s, p) => s + p.handles, 0)
    const rows = {
        cpu: {
            key: "cpu",
            labels: {
                name: "AMD Ryzen 7 8745HS w/ Radeon 780M Graphics",
                model: "AMD Ryzen 7 8745HS",
                virtualization: "已启用",
            },
            metrics: {
                cpu: state.cpu,
                kernel: state.kernel,
                cores: 16,
                physical: 8,
                sockets: 1,
                threads,
                handles,
                mhz: state.mhz,
                base_mhz: 3800,
                max_mhz: 4980,
                L1: 524288,
                L2: 8388608,
                L3: 16777216,
                temperature: state.temp,
                power: state.power,
                ...Object.fromEntries(cores.map((v, i) => [`core ${i}`, v])),
            },
        },
        memory: {
            key: "memory",
            labels: { name: "物理内存", kind: "DDR5" },
            metrics: {
                memory: state.memory,
                total: MEM_TOTAL,
                cached: state.cached,
                available: MEM_TOTAL - state.memory + state.cached,
                commit: state.commit,
            },
        },
        "disk:0": {
            key: "disk:0",
            labels: { name: "Samsung SSD 990 PRO 1TB", model: "NVMe", filesystem: "NTFS" },
            metrics: {
                read: state.read,
                write: state.write,
                busy: state.busy,
                temperature: 41,
            },
        },
        "disk:1": {
            key: "disk:1",
            labels: { name: "C: 系统 (NVMe)", filesystem: "NTFS" },
            metrics: { read: state.read * 0.6, write: state.write * 0.7, busy: state.busy * 0.8 },
        },
        "disk:2": {
            key: "disk:2",
            labels: { name: "F: 移动硬盘 (USB)", filesystem: "exFAT" },
            metrics: { read: state.read * 0.2, write: state.write * 0.1, busy: state.busy * 0.4 },
        },
        "net:0": {
            key: "net:0",
            labels: { name: "以太网 3", kind: "有线", status: "up" },
            metrics: {
                rx: state.rx,
                tx: state.tx,
                in: 8.4e9,
                out: 1.9e9,
                speed: 1000,
                errors: 0,
                packets: 912034,
                dropped: 0,
            },
        },
        "net:1": {
            key: "net:1",
            labels: { name: "WLAN 2", kind: "无线", status: "up" },
            metrics: { rx: state.rx * 0.4, tx: state.tx * 0.3, in: 2.1e9, out: 6.4e8, speed: 866 },
        },
        gpu: {
            key: "gpu",
            labels: { name: "AMD Radeon 780M Graphics" },
            metrics: {
                gpu: state.gpu,
                temperature: state.gpuTemp,
                power: 14.2,
                mem_info_vram_total: 2147483648,
                mem_info_vram_used: 1048576000,
            },
        },
        battery: {
            key: "battery",
            labels: { name: "电池", status: "AC" },
            metrics: { battery: 99, health: 96, power: 12.5 },
        },
        "sensor:0": {
            key: "sensor:0",
            labels: { name: "CPU 温度" },
            metrics: { temperature: state.temp },
        },
    }
    return { at, revision, rows }
}

function processesTable(at, revision) {
    const rows = {}
    for (const p of procs) {
        p.cpu = walk(p.cpu, p.cpuMax * 0.5, 0, p.cpuMax * 2)
        p.read = Math.random() < 0.15 ? rnd(0, 3e7) : 0
        p.write = Math.random() < 0.12 ? rnd(0, 2e7) : 0
        rows[p.key] = {
            key: p.key,
            labels: { name: p.name, path: p.path, user: p.user, status: "running" },
            metrics: {
                pid: p.pid,
                ppid: p.ppid,
                started: p.started,
                cpu: p.cpu,
                memory: p.memory,
                threads: p.threads,
                handles: p.handles,
                read: p.read,
                write: p.write,
            },
            allowed: p.locked ? [] : [1],
        }
    }
    return { at, revision, rows }
}

function servicesTable(at, revision) {
    const rows = {}
    serviceTemplates.forEach(([name, service, description, mode, status, user], i) => {
        const key = "svc:" + service
        rows[key] = {
            key,
            labels: { name, service, source: "SCM", status, mode, user, description },
            metrics: status === "running" ? { pid: 700 + i * 7 } : {},
            allowed: status === "running" ? [3, 4] : [2],
        }
    })
    return { at, revision, rows }
}

function startupTable(at, revision) {
    const rows = {}
    startupTemplates.forEach(([name, source, status, mode, user]) => {
        const key = `${source}:${name}`
        rows[key] = {
            key,
            labels: { name, source, status, mode, user },
            allowed: status === "enabled" ? [6] : status === "disabled" ? [5] : [],
        }
    })
    return { at, revision, rows }
}

function connectionsTable(at, revision) {
    const rows = {}
    for (const c of conns) {
        rows[c.key] = {
            key: c.key,
            labels: {
                name: c.name,
                protocol: c.protocol,
                family: c.family,
                local: c.local,
                remote: c.remote,
                status: c.status,
                first: c.first,
            },
            metrics: { pid: c.pid, port: c.port, remotePort: c.remotePort },
        }
    }
    return { at, revision, rows }
}

let revision = 0
function frame(topics) {
    const at = Date.now()
    revision++
    const tables = {}
    for (const topic of topics) {
        if (topic === "performance") tables.performance = performanceTable(at, revision)
        if (topic === "processes") tables.processes = processesTable(at, revision)
        if (topic === "services") tables.services = servicesTable(at, revision)
        if (topic === "startup") tables.startup = startupTable(at, revision)
        if (topic === "connections") tables.connections = connectionsTable(at, revision)
    }
    return {
        at,
        session: SESSION,
        name: "DESKTOP-DGHQAGM",
        hello: { platform: "windows", management: true },
        host: {
            hostname: "DESKTOP-DGHQAGM",
            platform_version: "Windows 11 专业版 24H2",
            version: "0.8.0",
            arch: "x86_64",
            mem_total: MEM_TOTAL,
        },
        state: {
            uptime: Math.floor((Date.now() - BOOT) / 1000),
            process_count: procs.length,
            net_in_speed: state.rx + state.rx * 0.4,
            net_out_speed: state.tx + state.tx * 0.3,
        },
        tables,
    }
}

/* ───────── 历史接口模拟 ───────── */
const historyValue = (metric, ts, i) => {
    const day = Math.sin(((ts / 86400000) % 1) * Math.PI * 2 - 1.6)
    const noise = rnd(-1, 1)
    switch (metric) {
        case "cpu":
        case "gpu":
            return clamp(38 + day * 22 + noise * 9, 2, 99)
        case "memory":
            return clamp(13e9 + day * 2.2e9 + noise * 6e8, 4e9, 31e9)
        case "swap":
            return clamp(1.2e9 + day * 3e8 + noise * 1e8, 1e8, 8e9)
        case "disk":
        case "read":
        case "write":
            return clamp(4e6 + day * 2e6 + noise * 3e6, 0, 9e7)
        case "net_in_speed":
        case "net_out_speed":
            return clamp(1.4e6 + day * 9e5 + noise * 8e5, 2e4, 6e7)
        case "net_in_transfer":
        case "net_out_transfer":
            return (i + 1) * 1.8e8
        case "temperature":
            return clamp(46 + day * 9 + noise * 3, 30, 92)
        case "load1":
            return clamp(1.2 + day * 0.9 + noise * 0.4, 0, 8)
        case "process_count":
            return Math.round(clamp(210 + day * 40 + noise * 12, 120, 340))
        case "tcp_conn":
            return Math.round(clamp(96 + day * 30 + noise * 10, 20, 260))
        case "udp_conn":
            return Math.round(clamp(64 + day * 18 + noise * 8, 10, 200))
        case "uptime":
            return Math.floor(ts / 1000) - Math.floor(BOOT / 1000)
        default:
            return rnd(0, 100)
    }
}
function historyPoints(metric, period) {
    const step = period === "30d" ? 7200000 : period === "7d" ? 1800000 : 30000
    const span = period === "30d" ? 2592000000 : period === "7d" ? 604800000 : 86400000
    const end = Date.now()
    const start = end - span
    const out = []
    for (let ts = start, i = 0; ts <= end; ts += step, i++)
        out.push({ ts, value: historyValue(metric, ts, i) })
    return out
}

/* ───────── HTTP ───────── */
const audit = []
const MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".map": "application/json",
}
const json = (res, code, body) => {
    const data = JSON.stringify(body)
    res.writeHead(code, {
        "content-type": "application/json; charset=utf-8",
        "content-length": Buffer.byteLength(data),
        "cache-control": "no-store",
    })
    res.end(data)
}
const readBody = (req) =>
    new Promise((resolve) => {
        let raw = ""
        req.on("data", (c) => (raw += c))
        req.on("end", () => {
            try {
                resolve(JSON.parse(raw || "{}"))
            } catch {
                resolve({})
            }
        })
    })

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${HOST}:${PORT}`)
    const p = url.pathname
    if (p.startsWith("/api/")) {
        if (p === "/api/v1/profile")
            return json(res, 200, {
                success: true,
                data: { id: 1, username: "admin", role: 0, agent_secret: "" },
            })
        if (p === "/api/v1/setting")
            return json(res, 200, {
                success: true,
                data: {
                    config: {
                        site_name: "任务管理器预览",
                        language: "zh-CN",
                        custom_code_dashboard: "",
                    },
                    version: "preview",
                    flavor: "dev",
                },
            })
        if (p === "/api/v1/server")
            return json(res, 200, {
                success: true,
                data: [
                    {
                        id: 1,
                        name: "DESKTOP-DGHQAGM",
                        uuid: "preview-0001",
                        online: true,
                        os: "windows",
                        arch: "x86_64",
                        version: "0.8.0",
                        last_active: Date.now(),
                    },
                ],
            })
        if (p === "/api/v2/audit") return json(res, 200, audit)
        const m = p.match(/^\/api\/v2\/servers\/(\d+)\/history$/)
        if (m)
            return json(res, 200, {
                success: true,
                data: {
                    server_id: Number(m[1]),
                    server_name: "DESKTOP-DGHQAGM",
                    metric: url.searchParams.get("metric"),
                    data_points: historyPoints(
                        url.searchParams.get("metric") || "cpu",
                        url.searchParams.get("period") || "1d",
                    ),
                },
            })
        const op = p.match(/^\/api\/v2\/servers\/(\d+)\/operations\/([\w-]+)$/)
        if (op) return json(res, 200, { status: "ok" })
        if (req.method === "POST" && /^\/api\/v2\/servers\/\d+\/(processes\/terminate|services\/action|startup\/toggle)$/.test(p)) {
            const body = await readBody(req)
            const row =
                procs.find((x) => x.key === body.key) ||
                serviceTemplates.find((x) => "svc:" + x[1] === body.key) ||
                startupTemplates.find((x) => `${x[1]}:${x[0]}` === body.key)
            audit.unshift({
                id: body.id || crypto.randomUUID(),
                server_id: Number(p.match(/servers\/(\d+)/)[1]),
                action: ["", "结束进程", "启动", "停止", "重启", "启用", "禁用"][body.action] ?? "操作",
                target: row ? (row.name ?? row[0]) : body.key,
                status: "ok",
                created_at: new Date().toISOString(),
            })
            if (body.action === 1) {
                const i = procs.findIndex((x) => x.key === body.key)
                if (i >= 0) procs.splice(i, 1)
            }
            return json(res, 200, { status: "ok" })
        }
        return json(res, 200, { success: true, data: [] })
    }
    if (p === "/") {
        res.writeHead(302, { location: "/dashboard/server/1/task-manager" })
        return res.end()
    }
    if (!p.startsWith("/dashboard")) {
        res.writeHead(404)
        return res.end("not found")
    }
    const rel = decodeURIComponent(p.slice("/dashboard".length)) || "/"
    let file = path.join(ROOT, rel)
    if (!file.startsWith(ROOT)) {
        res.writeHead(403)
        return res.end()
    }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, "index.html")
    const body = fs.readFileSync(file)
    res.writeHead(200, {
        "content-type": MIME[path.extname(file)] || "application/octet-stream",
        "content-length": body.length,
        "cache-control": "no-store",
    })
    res.end(body)
})

/* ───────── 最小 WebSocket 服务端（仅文本帧 + ping/pong） ───────── */
function decode(buf) {
    if (buf.length < 2) return null
    const opcode = buf[0] & 0x0f
    const masked = buf[1] & 0x80
    let len = buf[1] & 0x7f,
        offset = 2
    if (len === 126) {
        if (buf.length < 4) return null
        len = buf.readUInt16BE(2)
        offset = 4
    } else if (len === 127) {
        if (buf.length < 10) return null
        len = Number(buf.readBigUInt64BE(2))
        offset = 10
    }
    const need = offset + (masked ? 4 : 0) + len
    if (buf.length < need) return null
    const payload = Buffer.from(buf.subarray(offset + (masked ? 4 : 0), need))
    if (masked) {
        const mask = buf.subarray(offset, offset + 4)
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
    }
    return { opcode, payload, rest: buf.subarray(need) }
}
function encode(text, opcode = 0x1) {
    const data = Buffer.from(text)
    let head
    if (data.length < 126) {
        head = Buffer.alloc(2)
        head[1] = data.length
    } else if (data.length < 65536) {
        head = Buffer.alloc(4)
        head[1] = 126
        head.writeUInt16BE(data.length, 2)
    } else {
        head = Buffer.alloc(10)
        head[1] = 127
        head.writeBigUInt64BE(BigInt(data.length), 2)
    }
    head[0] = 0x80 | opcode
    return Buffer.concat([head, data])
}
server.on("upgrade", (req, socket) => {
    if (!/^\/api\/v2\/servers\/\d+\/task-manager$/.test(new URL(req.url, "http://x").pathname)) {
        socket.destroy()
        return
    }
    const key = req.headers["sec-websocket-key"]
    const accept = crypto
        .createHash("sha1")
        .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64")
    socket.write(
        [
            "HTTP/1.1 101 Switching Protocols",
            "Upgrade: websocket",
            "Connection: Upgrade",
            `Sec-WebSocket-Accept: ${accept}`,
            "",
            "",
        ].join("\r\n"),
    )
    let buffer = Buffer.alloc(0),
        timer = 0,
        topics = []
    const send = () => {
        if (socket.destroyed || !topics.length) return
        socket.write(encode(JSON.stringify(frame(topics))))
    }
    const restart = (seconds) => {
        clearInterval(timer)
        if (!topics.length) return
        timer = setInterval(send, Math.max(1, seconds) * 1000)
    }
    socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk])
        for (let msg; (msg = decode(buffer)); ) {
            buffer = msg.rest
            if (msg.opcode === 0x8) {
                socket.end(encode("", 0x8))
                return
            }
            if (msg.opcode === 0x9) {
                socket.write(encode(msg.payload.toString(), 0xa))
                continue
            }
            if (msg.opcode !== 0x1) continue
            let q
            try {
                q = JSON.parse(msg.payload.toString())
            } catch {
                continue
            }
            topics = Array.isArray(q.topics) ? q.topics : []
            restart(Number(q.seconds) || 1)
            send()
        }
    })
    const close = () => {
        clearInterval(timer)
        socket.destroy()
    }
    socket.on("close", close)
    socket.on("error", close)
})

server.listen(PORT, HOST, () => {
    console.log(`任务管理器预览已启动： http://${HOST}:${PORT}/`)
    console.log("  （模拟数据，仅用于交互原型核对；Ctrl+C 结束）")
})
