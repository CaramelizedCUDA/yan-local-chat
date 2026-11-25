// 言 · 桥接 · 只读指令判定：与页面 src/15-tools/20-command.js 的 isReadOnlyCommand 同一把尺。
// 名册写护栏的只读档能不能跑一条指令，桥接自己判——页面报上来的 readOnly 旗标只是页面的一面之词，
// 旧页面、乱写的页面都能拿它放行写型指令。两份实现必须同判：test/unit/fleet.test.mjs 有对照用例盯着
"use strict";

// 与 20-command.js 的 READ_ONLY_COMMAND / READ_ONLY_PIPE 逐字相同
const READ_ONLY_COMMAND =
    /^(?:git\s+(?:status|log|diff|show|rev-parse|ls-files|remote\s+-v)\b|git\s+branch(?:\s+(?:-a|-r|-v|-vv|--list))*\s*$|(?:ls|dir|tree|pwd|cat|type|head|tail|wc|grep|findstr|which|where|whoami|hostname|uname|uptime|free|df|du|ps|lscpu|lsmem|lsblk|lspci|lsusb|mount|id|groups|sw_vers|vm_stat)\b|Get-(?:ChildItem|Content|Location|Command|Item|ItemProperty|Date|ComputerInfo|CimInstance|WmiObject|Process|Service|NetAdapter|NetIPConfiguration|NetIPAddress|NetRoute|NetTCPConnection|NetUDPEndpoint|DnsClientServerAddress|Volume|Disk|Partition|PhysicalDisk|StorageReliabilityCounter|MpComputerStatus|HotFix|WinEvent|EventLog|ScheduledTask|LocalUser|LocalGroup|Acl|Package)\b|Select-String\b|(?:systeminfo|tasklist|driverquery|netstat)\b|ipconfig(?:\.exe)?(?:\s+\/(?:all|displaydns))?\s*$|sc(?:\.exe)?\s+query\b|wmic(?:\.exe)?\b[^\n]*\bget\b|wsl(?:\.exe)?\s+(?:--status|--version|-l\b|--list\b)|docker\s+(?:version|info|ps|images)\b|(?:node|npm|npx|python|python3|pip|dotnet|java|go|cargo|rustc|ruby|php|git)\s+(?:-v|-V|--version|version)\s*$)/i,
  READ_ONLY_PIPE =
    /^(?:Select-Object|Select-String|Where-Object|Sort-Object|Format-Table|Format-List|Out-String|ConvertTo-Json|Measure-Object|Group-Object|findstr|grep|head|tail|wc)\b/i;

function isReadOnlyCommand(command) {
  const text = String(command || "").trim();
  if (/[;&<>`\r\n{}]|\$\(|\|\|/.test(text) || /-(?:ComputerName|CimSession|Session|Credential)\b/i.test(text)) return false;
  if (/--output\b|--ext-diff\b/i.test(text)) return false;
  if (/\s-Wait\b|\btail\s+(?:-\w*f|--follow)/i.test(text)) return false;
  const parts = text.split("|").map(part => part.trim());
  return !!parts[0] && READ_ONLY_COMMAND.test(parts[0]) && parts.slice(1).every(part => READ_ONLY_PIPE.test(part));
}

module.exports = { isReadOnlyCommand };
