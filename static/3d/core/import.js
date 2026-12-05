// 本地模型导入：STL / GLB 在浏览器内解析、合并、摆正，不上传服务器。
//
// 约定：
//   - STL 常见为 Z 轴朝上，读入后绕 X 轴 -90°，转成 Three.js 的 Y 轴朝上；
//   - GLB 按 glTF 约定已经是 Y 轴朝上，不再旋转；
//   - 只接收自包含的 .glb（不接受 .gltf，避免它去请求外部贴图/二进制）；
//   - 合并所有网格、丢弃贴图和 UV，只保留位置和法线，方便统一预览和导出。

import * as THREE from '../vendor/three.module.js';
import { GLTFLoader } from '../vendor/addons/loaders/GLTFLoader.js';
import { STLLoader } from '../vendor/addons/loaders/STLLoader.js';

export const MAX_FILE_BYTES = 80 * 1024 * 1024;
export const MAX_TRIANGLES = 1200000;

export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / 1024 / 1024).toFixed(1)} MB`;
}

function reason(error) {
  return String(error && error.message ? error.message : error || '未知错误');
}

function cleanGeometry(source, matrix) {
  let geometry = source.index ? source.toNonIndexed() : source.clone();
  if (matrix) geometry.applyMatrix4(matrix);

  for (const name of Object.keys(geometry.attributes)) {
    if (name !== 'position' && name !== 'normal') geometry.deleteAttribute(name);
  }
  if (!geometry.attributes.normal) geometry.computeVertexNormals();
  geometry.morphAttributes = {};
  geometry.clearGroups();
  return geometry;
}

function assertPrintable(geometry, format) {
  const position = geometry.attributes.position;
  if (!position || !position.count) {
    throw new Error(`${format} 里没有可用的三角面。`);
  }
  if (position.count % 3 !== 0) {
    throw new Error(`${format} 的三角面数据不完整。`);
  }
  const triangles = Math.floor(position.count / 3);
  if (!triangles) throw new Error(`${format} 里没有可用的三角面。`);
  if (triangles > MAX_TRIANGLES) {
    throw new Error(`模型有 ${triangles.toLocaleString('zh-CN')} 个三角面，超过 ${MAX_TRIANGLES.toLocaleString('zh-CN')} 面上限；请先在 Hi3D 或建模软件里减面。`);
  }

  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const sizes = [box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z];
  if (!sizes.every(Number.isFinite) || Math.max(...sizes) <= 0) {
    throw new Error(`${format} 的尺寸无效，无法预览。`);
  }
  return triangles;
}

function readVec3(attribute, count) {
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i += 1) {
    out[i * 3] = attribute.getX(i);
    out[i * 3 + 1] = attribute.getY(i);
    out[i * 3 + 2] = attribute.getZ(i);
  }
  return out;
}

function mergeScene(root) {
  root.updateMatrixWorld(true);
  const parts = [];
  let vertexCount = 0;

  root.traverse((object) => {
    if (!object.isMesh || object.visible === false) return;
    if (!object.geometry || !object.geometry.attributes || !object.geometry.attributes.position) return;

    const geometry = cleanGeometry(object.geometry, object.matrixWorld);
    const count = geometry.attributes.position.count;
    if (count) {
      parts.push({
        position: readVec3(geometry.attributes.position, count),
        normal: readVec3(geometry.attributes.normal, count)
      });
      vertexCount += count;
    }
    geometry.dispose();
  });

  if (!parts.length) throw new Error('GLB 里没有找到网格，可能只包含相机、灯光或空节点。');

  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  let offset = 0;
  for (const part of parts) {
    positions.set(part.position, offset);
    normals.set(part.normal, offset);
    offset += part.position.length;
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  return merged;
}

/**
 * GLB 允许在 JSON 里引用外部 .bin 或贴图。我们只做本机预览，提前拒绝这类文件，
 * 避免浏览器替它发起网络请求。内嵌的 data: 资源不受影响。
 */
function inspectGlb(buffer) {
  if (buffer.byteLength < 20) throw new Error('不是有效的 GLB 文件。');
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== 0x46546c67) {
    throw new Error('不是有效的 GLB 文件：文件头不是 glTF 二进制格式。');
  }
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error(`仅支持 glTF 2.0 的 GLB，当前文件版本是 ${version}。`);
  const chunkLength = view.getUint32(12, true);
  const chunkType = view.getUint32(16, true);
  if (chunkType !== 0x4e4f534a || chunkLength > buffer.byteLength - 20) {
    throw new Error('不是有效的 GLB 文件：缺少 JSON 数据块。');
  }

  let doc;
  try {
    const text = new TextDecoder()
      .decode(new Uint8Array(buffer, 20, chunkLength))
      .replace(/\0+$/, '')
      .trim();
    doc = JSON.parse(text);
  } catch (error) {
    throw new Error('GLB 的 JSON 数据无法解析。');
  }

  const external = [];
  for (const key of ['buffers', 'images']) {
    for (const item of doc[key] || []) {
      if (item && item.uri && !/^data:/i.test(String(item.uri))) external.push(String(item.uri));
    }
  }
  if (external.length) {
    throw new Error('GLB 引用了外部资源，无法离线读取。请在 Hi3D 导出为单个内嵌资源的 GLB，或改导出 STL。');
  }
}

function gltfError(error) {
  const text = reason(error);
  if (/^(GLB|这个 GLB|不是有效|仅支持)/.test(text)) return text;
  if (/draco/i.test(text)) {
    return '这个 GLB 使用了 Draco 压缩，当前版本不支持。请在 Hi3D 导出未压缩的 GLB，或改导出 STL。';
  }
  if (/ktx2|basis|meshopt|meshoptimizer/i.test(text)) {
    return '这个 GLB 使用了当前版本不支持的压缩贴图或网格压缩，请改导出 STL。';
  }
  if (/fetch|network|Failed to load|Could not load/i.test(text)) {
    return 'GLB 引用了外部资源，无法离线读取。请让 Hi3D 导出为单个内嵌资源的 GLB，或改导出 STL。';
  }
  return `GLB 解析失败：${text}`;
}

/**
 * 读取用户选择的本机文件。只解析，不写入数据库、不发网络请求。
 * @param {File} file
 * @returns {Promise<{geometry: THREE.BufferGeometry, fileName: string, fileSize: number, triangles: number}>}
 */
export async function loadModelFile(file) {
  if (!file) throw new Error('没有选择文件。');
  const fileName = String(file.name || '未命名模型');
  const ext = fileName.toLowerCase().split('.').pop();
  if (ext !== 'stl' && ext !== 'glb') {
    throw new Error('只支持 .stl 或 .glb 文件；.gltf 请先在 Hi3D 导出为 GLB。');
  }
  const fileSize = Number(file.size) || 0;
  if (!fileSize) throw new Error('这个文件是空的。');
  if (fileSize > MAX_FILE_BYTES) {
    throw new Error(`文件 ${formatBytes(fileSize)}，超过 ${formatBytes(MAX_FILE_BYTES)} 上限。`);
  }

  let buffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (error) {
    throw new Error(`读取文件失败：${reason(error)}`);
  }

  let geometry;
  if (ext === 'stl') {
    let raw;
    try {
      raw = new STLLoader().parse(buffer);
    } catch (error) {
      throw new Error(`STL 解析失败：${reason(error)}`);
    }
    geometry = cleanGeometry(raw);
    // 多数切片/建模软件导出的 STL 是 Z 轴朝上，转成 Y 轴朝上再摆到打印平台。
    geometry.rotateX(-Math.PI / 2);
  } else {
    let gltf;
    try {
      inspectGlb(buffer);
      gltf = await new GLTFLoader().parseAsync(buffer, '');
    } catch (error) {
      throw new Error(gltfError(error));
    }
    geometry = mergeScene(gltf.scene);
  }

  const triangles = assertPrintable(geometry, ext === 'stl' ? 'STL' : 'GLB');
  return { geometry, fileName, fileSize, triangles };
}

/** 把模型摆到打印平台：X/Z 居中、底面落在 Y=0。 */
function dropToBed(geometry) {
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const centerX = (box.min.x + box.max.x) / 2;
  const centerZ = (box.min.z + box.max.z) / 2;
  geometry.translate(-centerX, -box.min.y, -centerZ);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}


/**
 * 从原始几何体生成用于预览/导出的副本：可选绕 X 轴转向、按最长边缩放、落床。
 * 原始 geometry 不会被修改，方便反复调整。
 */
export function shapeForPrint(base, { quarterTurns = 0, targetLongest = 0 } = {}) {
  const geometry = base.clone();
  const turns = ((Number(quarterTurns) || 0) % 4 + 4) % 4;
  if (turns) geometry.rotateX(Math.PI / 2 * turns);

  const target = Number(targetLongest) || 0;
  if (target > 0) {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox;
    const longest = Math.max(
      box.max.x - box.min.x,
      box.max.y - box.min.y,
      box.max.z - box.min.z
    );
    if (longest > 0) {
      const scale = target / longest;
      geometry.scale(scale, scale, scale);
    }
  }

  dropToBed(geometry);
  assertPrintable(geometry, '模型');
  return geometry;
}
