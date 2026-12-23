// 言 · 桥接 · 只读指令判定：与页面 src/15-tools/20-command.js 的 isReadOnlyCommand 同一把尺。
// 名册写护栏的只读档能不能跑一条指令，桥接自己判——页面报上来的 readOnly 旗标只是页面的一面之词，
// 旧页面、乱写的页面都能拿它放行写型指令。两份实现必须同判：test/unit/fleet.test.mjs 有对照用例盯着
"use strict";

const READ_ONLY_COMMAND =
    /^(?:git\s+(?:status|log|diff|show|rev-parse|ls-files|remote\s+-v)\b|git\s+branch(?:\s+(?:-a|-r|-v|-vv|--list))*\s*$|(?:ls|dir|tree|pwd|cat|type|head|tail|wc|grep|findstr|which|where|whoami|hostname|uname|uptime|free|df|du|ps|lscpu|lsmem|lsblk|lspci|lsusb|id|groups|sw_vers|vm_stat)\b|Get-(?:ChildItem|Content|Location|Command|Item|ItemProperty|Date|ComputerInfo|CimInstance|WmiObject|Process|Service|NetAdapter|NetIPConfiguration|NetIPAddress|NetRoute|NetTCPConnection|NetUDPEndpoint|DnsClientServerAddress|Volume|Disk|Partition|PhysicalDisk|StorageReliabilityCounter|MpComputerStatus|HotFix|WinEvent|EventLog|ScheduledTask|LocalUser|LocalGroup|Acl|Package)\b|Select-String\b|(?:systeminfo|tasklist|driverquery|netstat)\b|mount\s*$|ipconfig(?:\.exe)?(?:\s+\/(?:all|displaydns))?\s*$|sc(?:\.exe)?\s+query\b|wmic(?:\.exe)?\b[^\n]*\bget\b|wsl(?:\.exe)?\s+(?:--status|--version|-l\b|--list\b)|docker\s+(?:version|info|ps|images)\b|(?:node|npm|npx|python|python3|pip|dotnet|java|go|cargo|rustc|ruby|php|git)\s+(?:-v|-V|--version|version)\s*$)/i,
  READ_ONLY_PIPE =
    /^(?:Select-Object|Select-String|Where-Object|Sort-Object|Format-Table|Format-List|Out-String|ConvertTo-Json|Measure-Object|Group-Object|findstr|grep|head|tail|wc)\b/i;
function isReadOnlyCommand(command) {
  const text = String(command || "").trim();
  // 断句的字符都不算只读。回车与换行一样要挡：PowerShell 把单独一个 CR 也当换行
  // （`a\rb` 是两条语句），漏了它，一条删改指令就能藏在「只读」的名头下跑——问而后行里免确认，
  // 旁注里更是只认这个判据（旁注不请示、不转后台）。
  if (/[;&<>`\r\n{}()]|\|\|/.test(text) || /-(?:ComputerName|CimSession|Session|Credential)\b/i.test(text)) return false;
  // git log / diff 带 --output 会写文件，--ext-diff 会跑外部程序：都不算只读
  if (/--output\b|--ext-diff\b|--textconv\b/i.test(text)) return false;
  // 读着不放的（Get-Content -Wait、tail -f）会一直挂到超时；tree -o 写文件；wmic /output /node /format 可写盘、联远端或跑 XSL：都照样请示
  if (
    /\s-Wait\b|\btail\b[^\n|]*(?:\s-\w*f\b|\s--follow\b)|\btree\b[^\n|]*\s-o\b|\bwmic(?:\.exe)?\b[^\n|]*\/(?:output|node|format)\b/i.test(
      text
    )
  )
    return false;
  const parts = text.split("|").map(part => part.trim());
  // diff/show 与带补丁的 log（含 -L/-G/-S）可能运行仓库配置的外部程序。只认可明确关闭两者的简单写法。
  const gitPatch =
    /^git\s+(?:diff|show)\b/i.test(parts[0]) ||
    (/^git\s+log\b/i.test(parts[0]) &&
      /(?:\s-[A-Za-z]*[pcuLGS]\b|\s--(?:patch|cc|combined-all-paths|stat|numstat|shortstat|dirstat|raw)\b)/i.test(parts[0]));
  if (gitPatch) {
    const options = parts[0].split(/\s+--(?:\s|$)/, 1)[0];
    if (/["'\\]/.test(options)) return false;
    if (!/(?:^|\s)--no-textconv(?:\s|$)/i.test(options) || !/(?:^|\s)--no-ext-diff(?:\s|$)/i.test(options)) return false;
  }
  return !!parts[0] && READ_ONLY_COMMAND.test(parts[0]) && parts.slice(1).every(part => READ_ONLY_PIPE.test(part));
}

module.exports = { isReadOnlyCommand };
