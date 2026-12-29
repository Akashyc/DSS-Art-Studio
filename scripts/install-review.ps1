# Optional local image review. No global installation, GPU runtime, or remote inference.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$release = 'https://github.com/ggml-org/llama.cpp/releases/download/b13801/llama-b13801-bin-win-cpu-x64.zip'
$archiveHash = '2623467740c065b615f2632c3a93070618eb891d316ddfc3dd1ebd5fb372f2e2'
$source = 'https://huggingface.co/Qwen/Qwen3-VL-2B-Instruct-GGUF/resolve/main'

# Pin extracted files too, so a complete installation can be verified offline.
$tools = @{
    'ggml-base.dll' = '84215c920b9883e607e72ef52b5a4a16644a47d45eaa56b6925106178268546c'
    'ggml-cpu-alderlake.dll' = '269c5b48690380264fc790497939047842756ebb87212ebc50dd485f0ad8ef94'
    'ggml-cpu-cannonlake.dll' = '300310a472b5954d10268aa8e636ef6ee6531ae359858cd6dace535e340a6cb9'
    'ggml-cpu-cascadelake.dll' = '9fc261c5b39114a7b878bdb9f7e67a88e7517868b3667f6a3982782afe3249aa'
    'ggml-cpu-cooperlake.dll' = 'ca7a4d4e55dfa01a5518fafcbe77504cc077211b6509abe006c71b2ceb0e0a15'
    'ggml-cpu-haswell.dll' = '9908c9a1c6ed0208875b3fc08a8a3ba36656b502f9975e37321f2717d4558027'
    'ggml-cpu-icelake.dll' = '0efd9f54e70af5f4ee141c145c67eff885fddde0b545a81bea9f2d724de198ca'
    'ggml-cpu-ivybridge.dll' = 'b8e496094b80685902d22d381c6a7a94ba4b80893bd8c0fd010b200f2f47c975'
    'ggml-cpu-piledriver.dll' = 'f4db45f1cfdd80a40d1e6aa1276f5b3b4e2b3b1634527960a296f13ff03f5851'
    'ggml-cpu-sandybridge.dll' = '9d7e520c4b2f149714e9d686e1ecbd00e394ec3bc601d32404274348f2472cde'
    'ggml-cpu-sapphirerapids.dll' = '0f96bef9a3d18bf200be00cd8324440284d2ff46c9bc6ed3cae131bca5ff2b5f'
    'ggml-cpu-skylakex.dll' = 'cd9a16b7a6d4058fd7bbceb194221f451178a8d1f29ee6fc5b2a0f4bbf696658'
    'ggml-cpu-sse42.dll' = '35c913efa77580f7cb247bffe8624cc5034691357afd78de315b73ceb846edc2'
    'ggml-cpu-x64.dll' = '470099ab199bd299eb84adc601b4009550549e02a57f16919b6902c12975eff8'
    'ggml-cpu-zen4.dll' = '7ad2bdb69bab2bdc01a33941431af584422e65bd9a529c153c102ba4cfa81a97'
    'ggml.dll' = 'f9f2f30cc0c86350f5332b71fb4b1512d851a7ca5df8e86daa73a79b391621f0'
    'libomp.dll' = '1e4222f195d84e7355109d778e751dfe3c085e42c947f7fe3d7853181329dd40'
    'LICENSE-LLVM-OpenMP' = 'fdad1758a9e1f9d5a81e18879b3406772115edc92c24bfa36b70c654f325e8e4'
    'llama-common.dll' = '453609f66033a2b7b8f6c1e99a2000a068b7a45a2d730409c38b9965f233b0d8'
    'llama-mtmd-cli.exe' = '9c6a863dd792e590f66b5a53a90223aef0eb8affe327f33ccdd04cd951f357cb'
    'llama.dll' = 'c180bb6139a4c6cc2908796f799d599f7572ed109abfe808ed8afe2e7daeece4'
    'mtmd.dll' = 'b48c7c60a1d4a19cbc9ba38a5d35bf73d630e05d9b74c131cd0618100f6d89fc'
}
$weights = @{
    'Qwen3VL-2B-Instruct-Q4_K_M.gguf' = '089d75c52f4b7ffc56ba998ffc50aae89fcafc755f9e7208aacca281dca6c2ae'
    'mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf' = 'f9a68fabba69c3b81e153367b2c7521030b0fa8bb0de400c9599c8e6725f9c82'
}

function Get-ReviewDirectory([string]$relative) {
    $dir = $root
    foreach ($part in $relative.Split('\')) {
        $dir = Join-Path $dir $part
        $item = [IO.Directory]::CreateDirectory($dir)
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked directory: $dir" }
    }
    return $dir
}

function Install-ReviewFile([string]$path, [string]$expected, [scriptblock]$open) {
    if (Test-Path -LiteralPath $path) {
        $item = Get-Item -LiteralPath $path -Force
        if ($item.PSIsContainer -or $item.LinkType -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw "Not a local file: $path"
        }
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $expected) {
            throw "Different file exists, left untouched: $path"
        }
        return
    }
    Write-Host "Installing $path"
    $stream = & $open
    $temp = "$path.$([guid]::NewGuid()).part"
    try {
        $file = [IO.File]::Open($temp, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
        try {
            $stream.CopyTo($file)
            $file.Position = 0
            if ((Get-FileHash -InputStream $file -Algorithm SHA256).Hash -ne $expected) { throw "Invalid download: $temp" }
        } finally { $file.Dispose() }
        [IO.File]::Move($temp, $path)
    } finally { $stream.Dispose() }
}

for ($parent = Get-Item -LiteralPath $PSScriptRoot; $parent; $parent = $parent.Parent) {
    if ($parent.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Linked directory: $parent" }
}
$runtime = Get-ReviewDirectory '.runtime\review'
$models = Get-ReviewDirectory 'data\models\review'
$client = [Net.WebClient]::new()
$archive = $null
try {
    foreach ($name in $tools.Keys) {
        $path = Join-Path $runtime $name
        if (!$archive -and !(Test-Path -LiteralPath $path)) {
            Add-Type -AssemblyName System.IO.Compression
            $zip = [IO.MemoryStream]::new($client.DownloadData($release))
            if ((Get-FileHash -InputStream $zip -Algorithm SHA256).Hash -ne $archiveHash) { throw 'Invalid llama.cpp archive.' }
            $zip.Position = 0
            $archive = [IO.Compression.ZipArchive]::new($zip)
        }
        Install-ReviewFile $path $tools[$name] { $archive.GetEntry($name).Open() }
    }
    foreach ($name in $weights.Keys) {
        Install-ReviewFile (Join-Path $models $name) $weights[$name] { $client.OpenRead("$source/$name") }
    }
} finally {
    if ($archive) { $archive.Dispose() }
    $client.Dispose()
}
Write-Host 'Local image review ready (llama.cpp b13801 CPU, Qwen3-VL 2B).'
