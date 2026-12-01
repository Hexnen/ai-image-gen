# Depth format: 6 real maps, today total 7272 KiB

Errors at runtime = module pipeline (prepareDepth -> conditionDepth) vs today's 16-bit file. px = depth error x strength x 0.06 x short side (1024 px).
interior = pixels >3 px away from any depth jump >0.01 (where banding lives); any-pixel max is dominated by single edge pixels whose dilate/threshold decision flips.

| variant | total KiB | vs today | err16 max / mean | portrait interior max px @0.5 / @1.0 | portrait mean px @0.5 | share of px err>0.002 | portrait p99.9 depth err | any-pixel max px @0.5 | full-res interior max px @0.5 / @1.0 |
|---|---|---|---|---|---|---|---|---|---|
| 14-bit replicate (png16 container) | 5367 | -26.2% | 2 / 1.0 | 0.015 / 0.030 | 0.0003 | 0.001% | 4.88e-04 | 1.84 | 0.002 / 0.003 |
| 13-bit replicate (png16 container) | 4600 | -36.7% | 4 / 2.0 | 0.015 / 0.030 | 0.0006 | 0.002% | 4.88e-04 | 1.85 | 0.003 / 0.007 |
| 12-bit replicate (png16 container) | 3914 | -46.2% | 8 / 4.0 | 0.015 / 0.030 | 0.0011 | 0.003% | 4.88e-04 | 1.84 | 0.007 / 0.013 |
| 11-bit replicate (png16 container) | 3308 | -54.5% | 16 / 7.9 | 0.015 / 0.030 | 0.0026 | 0.006% | 4.88e-04 | 1.86 | 0.014 / 0.028 |
| 10-bit replicate (png16 container) | 2746 | -62.2% | 32 / 15.8 | 0.030 / 0.060 | 0.0051 | 0.012% | 9.77e-04 | 1.86 | 0.028 / 0.056 |
| 9-bit replicate (png16 container) | 2100 | -71.1% | 64 / 31.7 | 0.054 / 0.109 | 0.0130 | 0.020% | 1.72e-03 | 1.88 | 0.055 / 0.111 |
| 8-bit replicate (png16 container) | 1228 | -83.1% | 128 / 63.6 | 0.103 / 0.205 | 0.0270 | 13.249% | 3.27e-03 | 1.93 | 0.113 / 0.225 |
| 14-bit zerolow (png16 container) | 5324 | -26.8% | 3 / 1.0 | 0.015 / 0.030 | 0.0008 | 0.001% | 4.88e-04 | 1.84 | 0.002 / 0.005 |
| 13-bit zerolow (png16 container) | 4522 | -37.8% | 7 / 2.0 | 0.015 / 0.030 | 0.0016 | 0.002% | 4.88e-04 | 1.85 | 0.005 / 0.010 |
| 12-bit zerolow (png16 container) | 3768 | -48.2% | 15 / 4.1 | 0.015 / 0.030 | 0.0032 | 0.003% | 4.88e-04 | 1.86 | 0.011 / 0.022 |
| 11-bit zerolow (png16 container) | 3072 | -57.8% | 31 / 8.1 | 0.030 / 0.060 | 0.0076 | 0.005% | 9.77e-04 | 1.87 | 0.022 / 0.044 |
| 10-bit zerolow (png16 container) | 2399 | -67.0% | 63 / 16.3 | 0.045 / 0.090 | 0.0157 | 0.009% | 1.46e-03 | 1.89 | 0.045 / 0.090 |
| 9-bit zerolow (png16 container) | 1742 | -76.0% | 127 / 32.7 | 0.090 / 0.180 | 0.0308 | 4.372% | 2.93e-03 | 1.92 | 0.090 / 0.180 |
| 8-bit zerolow (png16 container) | 1166 | -84.0% | 255 / 65.5 | 0.180 / 0.360 | 0.0710 | 64.454% | 5.86e-03 | 1.99 | 0.181 / 0.361 |
| 8-bit grey PNG (real 8-bit file, loader de-quantizes) | 967 | -86.7% | 128 / 63.6 | 0.240 / 0.480 | 0.0278 | 13.881% | 5.96e-02 | 2.48 | 0.272 / 0.545 |

8-bit with the loader's de-quantize turned OFF (portrait path): interior max px @0.5 = 0.103, any-pixel max 1.93 px.
RG16 (8-bit RGB, R=hi G=lo, encodeDepthRG16 without mask): 8035 KiB.

## Per map (KiB, replicate quantizer, Paeth, CompressionStream)

| map | WxH | levels used | today | 14 | 13 | 12 | 11 | 10 | 8 in png16 | 8-bit grey PNG |
|---|---|---|---|---|---|---|---|---|---|---|
| allen-the-alien.browser-mx2d20o1 | 1024x1536 | 61224 | 1122 | 832 | 716 | 609 | 514 | 424 | 198 | 153 |
| allen-the-alien.generative-mx2d2xf3 | 1024x1536 | 64517 | 1412 | 1041 | 893 | 762 | 649 | 542 | 233 | 187 |
| allen-the-alien.generative-mx2fj412 | 1024x1536 | 64073 | 1396 | 1028 | 881 | 753 | 638 | 533 | 231 | 185 |
| atom-eve.browser-mx2csunq | 1024x1024 | 56283 | 883 | 657 | 564 | 479 | 404 | 340 | 162 | 124 |
| cecil-stedman.browser-mx2fb7p5 | 1024x1536 | 57301 | 1060 | 777 | 668 | 564 | 473 | 385 | 179 | 138 |
| cecil-stedman.generative-mx2fbpds | 1024x1536 | 58197 | 1400 | 1031 | 879 | 748 | 631 | 522 | 225 | 181 |

## PNG filter / deflate level (totals KiB; CompressionStream = what the browser can do; node zlib 9 = NOT available to CompressionStream)

| option | 16-bit | 12-bit replicate | 12-bit zero-low |
|---|---|---|---|
| filter 0 / CompressionStream | 15034 | 6165 | 5660 |
| filter 1 / CompressionStream | 8215 | 4059 | 3876 |
| filter 2 / CompressionStream | 6602 | 3512 | 3393 |
| filter 3 / CompressionStream | 7671 | 5351 | 5189 |
| filter 4 / CompressionStream | 7272 | 3914 | 3768 |
| filter adaptive / CompressionStream | 7269 | 3910 | 3765 |
| filter 4 / node zlib level 9 | 7230 | 3705 | 3558 |
| adaptive / node zlib level 9 | 7227 | 3701 | 3554 |
| filter 4 / node zlib level 6 (= CS?) | 7272 | 3914 | 3768 |
| filter 2 / node zlib level 9 | 6574 | 3312 | 3190 |
