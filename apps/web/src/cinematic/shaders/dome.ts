/** Decorative boundary shader: fresnel rim, faint hex pattern and a slow scan wave. It never encodes security state. */
export const domeVertex = /* glsl */ `
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying vec3 vLocal;
  void main() {
    vec4 world = modelMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * normal);
    vViewDir = normalize(cameraPosition - world.xyz);
    vLocal = position;
    gl_Position = projectionMatrix * viewMatrix * world;
  }
`;

export const domeFragment = /* glsl */ `
  uniform float uTime;
  uniform float uRadius;
  uniform float uOpacity;
  uniform vec3 uColor;
  uniform vec3 uMood;
  varying vec3 vNormalW;
  varying vec3 vViewDir;
  varying vec3 vLocal;

  // Distance to the nearest hexagon edge on a unit lattice.
  float hexEdge(vec2 p) {
    const vec2 s = vec2(1.7320508, 1.0);
    vec4 hC = floor(vec4(p, p - vec2(1.0, 0.5)) / s.xyxy) + 0.5;
    vec4 h = vec4(p - hC.xy * s, p - (hC.zw + 0.5) * s);
    vec2 a = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? h.xy : h.zw;
    vec2 q = abs(a);
    return 0.5 - max(dot(q, s * 0.5), q.y);
  }

  void main() {
    float fresnel = pow(1.0 - abs(dot(normalize(vNormalW), normalize(vViewDir))), 2.6);
    vec3 dir = normalize(vLocal);
    vec2 lattice = vec2(atan(dir.z, dir.x) * uRadius * 0.16, dir.y * uRadius * 0.34);
    float edge = 1.0 - smoothstep(0.0, 0.045, hexEdge(lattice * 0.9));
    float scan = smoothstep(0.06, 0.0, abs(fract(dir.y * 0.8 - uTime * 0.045) - 0.5) - 0.44);
    vec3 color = mix(uColor, uMood, 0.22);
    float alpha = fresnel * 0.55 + edge * 0.075 + scan * 0.04;
    gl_FragColor = vec4(color, alpha * uOpacity);
  }
`;
