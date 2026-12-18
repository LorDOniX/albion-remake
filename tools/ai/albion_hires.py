#!/usr/bin/env python3
"""The IS4Code/AlbionHiRes way of upscaling, over the frames tools/export-hd.mjs --ai-input wrote:

1. ESRGAN with an ESRGAN model (deviantPixelHD_250000.pth by default; spandrel loads also the other models of
   OpenModelDB) upscales <folder>/input,
2. waifu2x (nagadomi's nunif, CUnet "art", noise level 1, like waifu2x-caffe's CUnet level 1) takes the noise out,
3. the result is coloured by the original resized to its size (its luminance kept, colour from the original), which
   puts back the colours ESRGAN shifts, as AlbionHiRes does with ImageMagick,

into <folder>/output under the same names. tools/import-hd.mjs then cuts the images out of their borders, puts the
masks back as alpha and builds hd/ for the game. Run from the project root after bash tools/ai/setup.sh:

    .venv-ai/bin/python tools/ai/albion_hires.py [--groups pictures,map2d] [--import]

Only the frames still missing from output are done unless --force, so a run can go on where it stopped.
"""
import argparse
import shutil
import subprocess
import sys
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from spandrel import ImageModelDescriptor, ModelLoader

ROOT = Path(__file__).resolve().parents[2]


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    parser.add_argument('--folder', default='hd-ai', help='folder of export-hd.mjs --ai-input (default hd-ai)')
    parser.add_argument('--model', default='deviantPixelHD_250000.pth', help='ESRGAN model (.pth)')
    parser.add_argument('--groups', help='only these groups, by the start of the file names, e.g. pictures,map2d,monsters')
    parser.add_argument('--denoise', choices=['waifu2x', 'none'], default='waifu2x', help='denoising after ESRGAN')
    parser.add_argument('--noise-level', type=int, default=1, choices=[0, 1, 2, 3], help='waifu2x noise level (default 1)')
    parser.add_argument('--nunif', default='.ai-tools/nunif', help='where nunif (waifu2x) lies')
    parser.add_argument('--no-colorize', action='store_true', help='keep the colours ESRGAN made')
    parser.add_argument('--masks', action='store_true',
                        help='upscale the see-through masks with the model too (otherwise import-hd.mjs uses xBR)')
    parser.add_argument('--tile', type=int, default=512, help='largest piece of an image the model takes at once')
    parser.add_argument('--force', action='store_true', help='do again frames already in output')
    parser.add_argument('--import', dest='run_import', action='store_true', help='run tools/import-hd.mjs at the end')
    return parser.parse_args()


def load_model(path: Path, device: torch.device):
    descriptor = ModelLoader().load_from_file(str(path))
    if not isinstance(descriptor, ImageModelDescriptor):
        sys.exit(f'{path}: není model pro zvětšování obrázků.')
    descriptor.model.eval().to(device)
    half = device.type == 'cuda' and descriptor.supports_half
    if half:
        descriptor.model.half()
    print(f'Model {path.name}: {descriptor.architecture.name}, {descriptor.scale}×, {"fp16" if half else "fp32"}, {device}')
    return descriptor, half


@torch.inference_mode()
def upscale(descriptor, half: bool, device: torch.device, image: Image.Image, tile: int):
    """The model over an RGB image; larger ones in overlapping pieces."""
    pixels = torch.from_numpy(np.asarray(image.convert('RGB'), dtype=np.float32) / 255).permute(2, 0, 1)[None]
    pixels = pixels.to(device, torch.float16 if half else torch.float32)
    scale = descriptor.scale
    _, _, height, width = pixels.shape
    if max(height, width) <= tile:
        result = descriptor(pixels)
    else:
        overlap = 16
        result = torch.zeros((1, 3, height * scale, width * scale), device=device, dtype=pixels.dtype)
        for top in range(0, height, tile - 2 * overlap):
            for left in range(0, width, tile - 2 * overlap):
                y0, x0 = max(0, top - overlap), max(0, left - overlap)
                y1, x1 = min(height, top + tile - overlap), min(width, left + tile - overlap)
                piece = descriptor(pixels[:, :, y0:y1, x0:x1])
                # Keep the piece without its overlap with the neighbours.
                ty0, tx0 = top - y0, left - x0
                ty1, tx1 = min(top + tile - 2 * overlap, height) - y0, min(left + tile - 2 * overlap, width) - x0
                result[:, :, top * scale:(y0 + ty1) * scale, left * scale:(x0 + tx1) * scale] = \
                    piece[:, :, ty0 * scale:ty1 * scale, tx0 * scale:tx1 * scale]
    array = result[0].float().clamp(0, 1).permute(1, 2, 0).cpu().numpy()
    return Image.fromarray((array * 255).round().astype(np.uint8))


def colorize(upscaled: Image.Image, original: Image.Image):
    """The luminance of the upscaled image with the colour (YCbCr chroma) of the original resized to its size."""
    luminance = upscaled.convert('YCbCr').split()[0]
    _, cb, cr = original.convert('RGB').resize(upscaled.size, Image.Resampling.BICUBIC).convert('YCbCr').split()
    return Image.merge('YCbCr', (luminance, cb, cr)).convert('RGB')


def main():
    args = parse_args()
    folder = (ROOT / args.folder).resolve()
    inputs, outputs = folder / 'input', folder / 'output'
    if not inputs.is_dir():
        sys.exit(f'{inputs} chybí: nejdřív spusťte node tools/export-hd.mjs --ai-input.')
    model_path = (ROOT / args.model).resolve()
    if not model_path.is_file():
        sys.exit(f'{model_path} chybí.')
    groups = [group.strip() for group in args.groups.split(',')] if args.groups else None
    files = sorted(path.name for path in inputs.glob('*.png')
                   if not groups or any(path.name.startswith(group) for group in groups))
    todo = [name for name in files if args.force or not (outputs / name).exists()]
    print(f'{len(todo)} z {len(files)} snímků ke zpracování')
    if not todo:
        return
    device = torch.device('cuda' if torch.cuda.is_available() else 'cpu')
    if device.type == 'cpu':
        print('Pozor: CUDA není dostupná, poběží to na procesoru (pomalu).')
    descriptor, half = load_model(model_path, device)

    # 1. ESRGAN into a work folder.
    work = folder / 'work'
    esrgan, denoised = work / 'esrgan', work / 'denoised'
    for path in (esrgan, denoised):
        shutil.rmtree(path, ignore_errors=True)
        path.mkdir(parents=True)
    for index, name in enumerate(todo, 1):
        upscale(descriptor, half, device, Image.open(inputs / name), args.tile).save(esrgan / name)
        if index % 500 == 0 or index == len(todo):
            print(f'ESRGAN: {index}/{len(todo)}')

    # 2. waifu2x noise reduction (nunif's command line over the folder).
    source = esrgan
    if args.denoise == 'waifu2x':
        nunif = (ROOT / args.nunif).resolve()
        if not (nunif / 'waifu2x').is_dir():
            sys.exit(f'{nunif} chybí: spusťte bash tools/ai/setup.sh, nebo použijte --denoise none.')
        command = [sys.executable, '-m', 'waifu2x.cli', '--style', 'art', '-m', 'noise', '-n', str(args.noise_level),
                   '-i', str(esrgan), '-o', str(denoised)]
        if device.type == 'cpu':
            command += ['--gpu', '-1']
        print('waifu2x:', ' '.join(command[1:]))
        subprocess.run(command, cwd=nunif, check=True)
        source = denoised

    # 3. The colours of the original, into output.
    outputs.mkdir(exist_ok=True)
    for name in todo:
        result = Image.open(source / name).convert('RGB')
        if not args.no_colorize:
            result = colorize(result, Image.open(inputs / name))
        result.save(outputs / name)
    print(f'{outputs}: {len(todo)} snímků')

    # The masks, if asked: the model over them, kept grey.
    if args.masks:
        masks_in, masks_out = folder / 'input-masks', folder / 'output-masks'
        masks_out.mkdir(exist_ok=True)
        masks = [name for name in todo if (masks_in / name).exists()]
        for name in masks:
            upscale(descriptor, half, device, Image.open(masks_in / name), args.tile).convert('L').convert('RGB').save(masks_out / name)
        print(f'{masks_out}: {len(masks)} masek')

    shutil.rmtree(work, ignore_errors=True)
    if args.run_import:
        subprocess.run(['node', 'tools/import-hd.mjs', args.folder], cwd=ROOT, check=True)


if __name__ == '__main__':
    main()
