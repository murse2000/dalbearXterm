param([Parameter(Mandatory)][string]$OutputDir, [Parameter(Mandatory)][string]$Version)
$ErrorActionPreference = 'Stop'
$expected = $env:DALBEAR_SIGN_THUMBPRINT.Trim()
function Assert-ReleaseSignature([string]$File) {
    $sig = Get-AuthenticodeSignature -LiteralPath $File
    if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne $expected -or !$sig.TimeStamperCertificate) {
        throw "Invalid release signature or missing timestamp: $File"
    }
}
Assert-ReleaseSignature (Join-Path $OutputDir 'DalbearXterm-win-Setup.exe')
Add-Type -AssemblyName System.IO.Compression.FileSystem
foreach ($name in @('DalbearXterm-win-Portable.zip', "DalbearXterm-$Version-full.nupkg")) {
    $archive = [IO.Compression.ZipFile]::OpenRead((Join-Path $OutputDir $name))
    try {
        foreach ($binary in @('dalbearXterm.exe','dalbear-backend.exe')) {
            $entries = @($archive.Entries | Where-Object Name -eq $binary)
            if ($entries.Count -ne 1) { throw "Expected one $binary in $name" }
            $temp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString() + '.exe')
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $temp)
            try { Assert-ReleaseSignature $temp } finally { Remove-Item -LiteralPath $temp }
        }
    } finally { $archive.Dispose() }
}
