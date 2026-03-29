import { Buffer } from 'buffer';
import { decode as decodePng } from 'fast-png';
import jpeg from 'jpeg-js';

const CACHE_CONTROL = 'public, max-age=31536000, immutable';
const VARIANT_PREFIX = '__variants__';
const DEFAULT_JPEG_QUALITY = 95;
const MAX_DIMENSION = 4096;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;

if (!globalThis.Buffer) {
  globalThis.Buffer = Buffer;
}

function parseDimensionParam(rawValue) {
  if (rawValue === null) {
    return 0;
  }

  const parsed = Number.parseInt(rawValue, 10);
  if (Number.isNaN(parsed) || parsed <= 0) {
    return 0;
  }

  return Math.min(parsed, MAX_DIMENSION);
}

function parseQualityParam(rawQuality) {
  if (rawQuality === null) {
    return null;
  }

  const parsed = Number.parseInt(rawQuality, 10);
  if (Number.isNaN(parsed)) {
    return null;
  }

  return Math.min(10, Math.max(1, parsed));
}

function mapQualityLevelToJpeg(level) {
  if (level === null) {
    return DEFAULT_JPEG_QUALITY;
  }

  return level * 10;
}

function detectSourceFormat(contentType, bytes, objectKey) {
  const normalizedType = (contentType || '').toLowerCase();
  const normalizedKey = objectKey.toLowerCase();

  if (
    normalizedType.includes('image/png') ||
    normalizedKey.endsWith('.png') ||
    (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)
  ) {
    return 'png';
  }

  if (
    normalizedType.includes('image/jpeg') ||
    normalizedType.includes('image/jpg') ||
    normalizedKey.endsWith('.jpg') ||
    normalizedKey.endsWith('.jpeg') ||
    (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
  ) {
    return 'jpeg';
  }

  throw new Error(`Unsupported source format for ${objectKey}`);
}

function isImageLikeSource(contentType, objectKey) {
  const normalizedType = (contentType || '').toLowerCase();
  const normalizedKey = objectKey.toLowerCase();

  if (normalizedType.startsWith('image/')) {
    return true;
  }

  return (
    normalizedKey.endsWith('.png') ||
    normalizedKey.endsWith('.jpg') ||
    normalizedKey.endsWith('.jpeg') ||
    normalizedKey.endsWith('.webp') ||
    normalizedKey.endsWith('.gif') ||
    normalizedKey.endsWith('.bmp') ||
    normalizedKey.endsWith('.avif') ||
    normalizedKey.endsWith('.svg') ||
    normalizedKey.endsWith('.ico') ||
    normalizedKey.endsWith('.tif') ||
    normalizedKey.endsWith('.tiff')
  );
}

function isTransformableImageSource(contentType, objectKey) {
  const normalizedType = (contentType || '').toLowerCase();
  const normalizedKey = objectKey.toLowerCase();

  if (normalizedType.includes('image/png')) {
    return true;
  }

  if (normalizedType.includes('image/jpeg') || normalizedType.includes('image/jpg')) {
    return true;
  }

  return normalizedKey.endsWith('.png') || normalizedKey.endsWith('.jpg') || normalizedKey.endsWith('.jpeg');
}

function toRgba(data, channels, width, height) {
  const pixelCount = width * height;
  const rgba = new Uint8Array(pixelCount * 4);

  if (channels === 4) {
    rgba.set(data);
    return rgba;
  }

  for (let srcIndex = 0, dstIndex = 0; dstIndex < rgba.length; srcIndex += channels, dstIndex += 4) {
    if (channels === 1) {
      const value = data[srcIndex];
      rgba[dstIndex] = value;
      rgba[dstIndex + 1] = value;
      rgba[dstIndex + 2] = value;
      rgba[dstIndex + 3] = 255;
      continue;
    }

    if (channels === 2) {
      const value = data[srcIndex];
      rgba[dstIndex] = value;
      rgba[dstIndex + 1] = value;
      rgba[dstIndex + 2] = value;
      rgba[dstIndex + 3] = data[srcIndex + 1];
      continue;
    }

    rgba[dstIndex] = data[srcIndex];
    rgba[dstIndex + 1] = data[srcIndex + 1];
    rgba[dstIndex + 2] = data[srcIndex + 2];
    rgba[dstIndex + 3] = 255;
  }

  return rgba;
}

function decodeImage(bytes, contentType, objectKey) {
  const sourceFormat = detectSourceFormat(contentType, bytes, objectKey);

  if (sourceFormat === 'png') {
    const decoded = decodePng(bytes);

    if (decoded.depth !== 8) {
      throw new Error(`Unsupported PNG depth ${decoded.depth} for ${objectKey}`);
    }

    return {
      width: decoded.width,
      height: decoded.height,
      data: toRgba(decoded.data, decoded.channels, decoded.width, decoded.height),
    };
  }

  const decoded = jpeg.decode(bytes, {
    useTArray: true,
    formatAsRGBA: true,
  });

  return {
    width: decoded.width,
    height: decoded.height,
    data: decoded.data,
  };
}

function calculateTargetSize(originalWidth, originalHeight, width, height) {
  if (!width && !height) {
    return {
      width: originalWidth,
      height: originalHeight,
    };
  }

  if (width && height) {
    return { width, height };
  }

  if (width) {
    return {
      width,
      height: Math.max(1, Math.round((originalHeight * width) / originalWidth)),
    };
  }

  return {
    width: Math.max(1, Math.round((originalWidth * height) / originalHeight)),
    height,
  };
}

function resizeRgbaBilinear(source, sourceWidth, sourceHeight, targetWidth, targetHeight) {
  if (sourceWidth === targetWidth && sourceHeight === targetHeight) {
    return source;
  }

  const output = new Uint8Array(targetWidth * targetHeight * 4);
  const xRatio = sourceWidth / targetWidth;
  const yRatio = sourceHeight / targetHeight;

  for (let targetY = 0; targetY < targetHeight; targetY += 1) {
    const sourceY = (targetY + 0.5) * yRatio - 0.5;
    const y0 = Math.max(0, Math.floor(sourceY));
    const y1 = Math.min(sourceHeight - 1, y0 + 1);
    const yWeight = sourceY - y0;

    for (let targetX = 0; targetX < targetWidth; targetX += 1) {
      const sourceX = (targetX + 0.5) * xRatio - 0.5;
      const x0 = Math.max(0, Math.floor(sourceX));
      const x1 = Math.min(sourceWidth - 1, x0 + 1);
      const xWeight = sourceX - x0;
      const outputIndex = (targetY * targetWidth + targetX) * 4;

      for (let channel = 0; channel < 4; channel += 1) {
        const topLeft = source[(y0 * sourceWidth + x0) * 4 + channel];
        const topRight = source[(y0 * sourceWidth + x1) * 4 + channel];
        const bottomLeft = source[(y1 * sourceWidth + x0) * 4 + channel];
        const bottomRight = source[(y1 * sourceWidth + x1) * 4 + channel];
        const top = topLeft + (topRight - topLeft) * xWeight;
        const bottom = bottomLeft + (bottomRight - bottomLeft) * xWeight;

        output[outputIndex + channel] = Math.round(top + (bottom - top) * yWeight);
      }
    }
  }

  return output;
}

function flattenAlphaToWhite(rgbaData) {
  const output = new Uint8Array(rgbaData.length);

  for (let index = 0; index < rgbaData.length; index += 4) {
    const alpha = rgbaData[index + 3] / 255;
    output[index] = Math.round(rgbaData[index] * alpha + 255 * (1 - alpha));
    output[index + 1] = Math.round(rgbaData[index + 1] * alpha + 255 * (1 - alpha));
    output[index + 2] = Math.round(rgbaData[index + 2] * alpha + 255 * (1 - alpha));
    output[index + 3] = 255;
  }

  return output;
}

function getVariantKey(objectKey, width, height, jpegQuality) {
  return `${VARIANT_PREFIX}/${objectKey}/w${width}_h${height}_q${jpegQuality}.jpg`;
}

function createImageHeaders(baseHeaders, extraHeaders = {}) {
  const headers = new Headers(baseHeaders);
  headers.set('Cache-Control', CACHE_CONTROL);

  for (const [key, value] of Object.entries(extraHeaders)) {
    headers.set(key, value);
  }

  return headers;
}

function responseFromR2Object(object, extraHeaders = {}) {
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('etag', object.httpEtag);

  return new Response(object.body, {
    headers: createImageHeaders(headers, extraHeaders),
  });
}

function responseFromBytes(bytes, contentType, etag, extraHeaders = {}) {
  const headers = new Headers();

  if (contentType) {
    headers.set('Content-Type', contentType);
  }

  if (etag) {
    headers.set('etag', etag);
  }

  return new Response(bytes, {
    headers: createImageHeaders(headers, extraHeaders),
  });
}

export default {
  async fetch(request, env, ctx) {
    if (request.method !== 'GET') {
      return new Response('Method not allowed', { status: 405 });
    }

    const url = new URL(request.url);
    let objectKey;

    try {
      objectKey = decodeURIComponent(url.pathname.slice(1));
    } catch {
      return new Response('Bad Request: Invalid encoded image path', { status: 400 });
    }

    if (!objectKey) {
      return new Response('Bad Request: No image path provided', { status: 400 });
    }

    const width = parseDimensionParam(url.searchParams.get('w'));
    const height = parseDimensionParam(url.searchParams.get('h'));
    const qualityLevel = parseQualityParam(url.searchParams.get('q'));
    const jpegQuality = mapQualityLevelToJpeg(qualityLevel);

    const cache = caches.default;
    url.searchParams.sort();
    const cacheKey = new Request(url.toString(), request);

    let response = await cache.match(cacheKey);
    if (response) {
      return response;
    }

    const sourceHead = await env.MY_BUCKET.head(objectKey);
    if (!sourceHead) {
      return new Response('Image Not Found in R2', { status: 404 });
    }

    const sourceHeaders = new Headers();
    sourceHead.writeHttpMetadata(sourceHeaders);
    const sourceContentType = sourceHeaders.get('Content-Type') || '';
    const sourceEtag = sourceHead.httpEtag;
    const isImageLike = isImageLikeSource(sourceContentType, objectKey);
    const isTransformable = isTransformableImageSource(sourceContentType, objectKey);
    const shouldBypassProcessing =
      sourceHead.size > MAX_SOURCE_BYTES || !isTransformable;

    if (!width && !height && qualityLevel === null) {
      const originalObject = await env.MY_BUCKET.get(objectKey);
      if (!originalObject) {
        return new Response('Image Not Found in R2', { status: 404 });
      }

      response = responseFromR2Object(originalObject, {
        'X-Image-Engine': 'source-original',
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    if (shouldBypassProcessing) {
      const originalObject = await env.MY_BUCKET.get(objectKey);
      if (!originalObject) {
        return new Response('Image Not Found in R2', { status: 404 });
      }

      response = responseFromR2Object(originalObject, {
        'X-Image-Engine': 'source-bypass',
        'X-Image-Skip-Reason': sourceHead.size > MAX_SOURCE_BYTES
          ? 'source-too-large'
          : isImageLike
            ? 'unsupported-image-type'
            : 'unsupported-source-type',
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    const variantKey = getVariantKey(objectKey, width, height, jpegQuality);
    const cachedVariantObject = await env.MY_BUCKET.get(variantKey);
    if (cachedVariantObject) {
      response = responseFromR2Object(cachedVariantObject, {
        'X-Image-Engine': 'r2-variant',
        'X-Image-Variant-Key': variantKey,
      });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    }

    const sourceObject = await env.MY_BUCKET.get(objectKey);
    if (!sourceObject) {
      return new Response('Image Not Found in R2', { status: 404 });
    }

    let sourceBytes;

    try {
      const sourceBuffer = await sourceObject.arrayBuffer();
      sourceBytes = new Uint8Array(sourceBuffer);
      const decoded = decodeImage(sourceBytes, sourceContentType, objectKey);
      const targetSize = calculateTargetSize(decoded.width, decoded.height, width, height);
      const resized = resizeRgbaBilinear(
        decoded.data,
        decoded.width,
        decoded.height,
        targetSize.width,
        targetSize.height,
      );
      const opaqueRgba = flattenAlphaToWhite(resized);
      const encoded = jpeg.encode(
        {
          data: opaqueRgba,
          width: targetSize.width,
          height: targetSize.height,
        },
        jpegQuality,
      );

      const transformedHeaders = createImageHeaders(
        {
          'Content-Type': 'image/jpeg',
        },
        {
          'X-Image-Engine': 'worker-js',
          'X-Image-Quality': String(jpegQuality),
          'X-Image-Variant-Key': variantKey,
        },
      );

      response = new Response(encoded.data, { headers: transformedHeaders });

      ctx.waitUntil(
        Promise.all([
          cache.put(cacheKey, response.clone()),
          env.MY_BUCKET.put(variantKey, encoded.data, {
            httpMetadata: {
              contentType: 'image/jpeg',
              cacheControl: CACHE_CONTROL,
            },
          }),
        ]),
      );

      return response;
    } catch (error) {
      console.error('Image Processing Error:', error);
      if (sourceBytes) {
        return responseFromBytes(sourceBytes, sourceContentType, sourceEtag, {
          'X-Image-Engine': 'fallback-original',
        });
      }

      const fallbackObject = await env.MY_BUCKET.get(objectKey);
      if (!fallbackObject) {
        return new Response('Image Not Found in R2', { status: 404 });
      }

      return responseFromR2Object(fallbackObject, {
        'X-Image-Engine': 'fallback-original',
      });
    }
  },
};
