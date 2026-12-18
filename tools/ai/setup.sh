#!/usr/bin/env bash
# Prepares the AI upscaling of tools/ai/albion_hires.py (the IS4Code/AlbionHiRes way): a Python environment in
# .venv-ai with PyTorch (CUDA 12.8 wheels, which the RTX 50 series needs; CPU works too, slowly), spandrel to load ESRGAN
# models and Pillow, and nunif (nagadomi's PyTorch waifu2x) in .ai-tools/nunif with its models. Run from the project root:
#   bash tools/ai/setup.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
python3 -m venv .venv-ai
.venv-ai/bin/pip install --upgrade pip
.venv-ai/bin/pip install torch torchvision --index-url https://download.pytorch.org/whl/cu128
.venv-ai/bin/pip install spandrel pillow numpy
if [ ! -d .ai-tools/nunif ]; then
  mkdir -p .ai-tools
  git clone --depth 1 https://github.com/nagadomi/nunif.git .ai-tools/nunif
fi
# nunif's own requirements, without letting them replace the CUDA build of PyTorch.
grep -v -i -E '^(torch|torchvision)\b' .ai-tools/nunif/requirements.txt > .ai-tools/nunif-requirements.txt
.venv-ai/bin/pip install -r .ai-tools/nunif-requirements.txt
(cd .ai-tools/nunif && ../../.venv-ai/bin/python -m waifu2x.download_models)
.venv-ai/bin/python -c "import torch; print('PyTorch', torch.__version__, '| CUDA:', torch.cuda.is_available(), torch.cuda.get_device_name(0) if torch.cuda.is_available() else '')"
# WebP pages of the HD pack (tools/hd-common.mjs).
npm install -D sharp
