# Keep both Python and packages inside the studio.
param([switch]$Nvfp4Only, [switch]$PortraitOnly)
if ($Nvfp4Only -and $PortraitOnly) { throw 'Choose one installation mode.' }
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$env:UV_PYTHON_INSTALL_DIR = Join-Path $root '.runtime\python'
$env:UV_PYTHON_BIN_DIR = Join-Path $root '.runtime\python-bin'
$env:UV_CACHE_DIR = Join-Path $root '.runtime\cache\uv'
$env:UV_LINK_MODE = 'copy'
$env:UV_SYSTEM_CERTS = 'true'
$env:UV_HTTP_TIMEOUT = '120'
$venv = Join-Path $root '.runtime\media-tools'
$python = Join-Path $venv 'Scripts\python.exe'
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) { throw 'uv is required to install the optional CPU media tools.' }
if (-not (Test-Path -LiteralPath $python)) {
    uv venv --no-project --managed-python --python 3.12 $venv
    if ($LASTEXITCODE) { throw 'Media Python installation failed.' }
}
if ($Nvfp4Only) {
    uv pip install --python $python --only-binary :all: numpy==2.2.6
    if ($LASTEXITCODE) { throw 'NVFP4 dependencies failed to install.' }
    & $python -I -B -c "import numpy; print('NVFP4 conversion ready')"
    if ($LASTEXITCODE) { throw 'NVFP4 dependency check failed.' }
    return
}
$portrait = @('numpy==2.2.6', 'pillow==12.3.0', 'onnxruntime==1.32.0', 'opencv-python-headless==4.12.0.88')
if ($PortraitOnly) {
    uv pip install --python $python --only-binary :all: @portrait
    if ($LASTEXITCODE) { throw 'Portrait dependencies failed to install.' }
    & $python -I -B -c "import numpy,PIL,onnxruntime,cv2; print('Portrait tools ready')"
    if ($LASTEXITCODE) { throw 'Portrait dependency check failed.' }
    return
}
uv pip install --python $python --only-binary :all: @portrait safetensors==0.8.0 tqdm filelock typing-extensions sympy networkx jinja2 fsspec setuptools
if ($LASTEXITCODE) { throw 'Media dependencies failed to install.' }
# Use CPU inference only. Do not bring in Gradio or a second, GUI-enabled OpenCV.
uv pip install --python $python --only-binary :all: --no-deps rtmlib==0.0.16 depth-anything-v2==0.1.0
if ($LASTEXITCODE) { throw 'Control processors failed to install.' }
uv pip install --python $python --only-binary :all: --no-deps --index-url https://download.pytorch.org/whl/cpu torch==2.9.1+cpu torchvision==0.24.1+cpu
if ($LASTEXITCODE) { throw 'CPU PyTorch failed to install.' }
& $python -I -B -c "import torch,cv2,rtmlib,onnxruntime,safetensors,PIL,depth_anything_v2.dpt; print('Media tools ready')"
if ($LASTEXITCODE) { throw 'Media tools could not load.' }
