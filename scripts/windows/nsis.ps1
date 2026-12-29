# Download the portable compiler. It is never registered on the host.
param([Parameter(Mandatory=$true)][string]$Destination)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$url = 'https://downloads.sourceforge.net/project/nsis/NSIS%203/3.13/nsis-3.13.zip'
$agent = 'Wget/1.21.3'
$headers = @{ Referer='https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/nsis-3.13.zip/download' }
Invoke-WebRequest -UseBasicParsing -Uri $url -Headers $headers -UserAgent $agent -TimeoutSec 80 -OutFile $Destination
# Some mirrors respond with a SourceForge download page instead of a redirect.
if ((Get-Item -LiteralPath $Destination).Length -lt 1000000) {
  $page = Get-Content -LiteralPath $Destination -Raw
  $match = [regex]::Match($page, '<meta http-equiv="refresh" content="[0-9]+; url=(https://downloads\.sourceforge\.net/[^"]+)"')
  if ($match.Success) {
    $next = [Net.WebUtility]::HtmlDecode($match.Groups[1].Value)
    Invoke-WebRequest -UseBasicParsing -Uri $next -Headers $headers -UserAgent $agent -TimeoutSec 80 -OutFile $Destination
  }
}
