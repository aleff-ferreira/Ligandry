// Resolve only the opaque depth. Colour, overlays and the original multisample
// depth buffer stay in place. A renderer without a matching attachment draws
// the same geometry and illumination without screen-space contact shadows.
export class ContactDepth {
  private target: WebGLFramebuffer | null = null;
  private texture: WebGLTexture | null = null;
  private width = 0;
  private height = 0;
  private failed = false;

  constructor(private readonly gl: WebGL2RenderingContext) {}

  resolve(width: number, height: number, source: WebGLFramebuffer | null): boolean {
    if (this.failed || width * height > 12_000_000) return false;
    const gl = this.gl;
    if (width !== this.width || height !== this.height) {
      this.dispose();
      this.target = gl.createFramebuffer();
      this.texture = gl.createTexture();
      if (!this.target || !this.texture) {
        this.dispose();
        this.failed = true;
        return false;
      }
      this.width = width;
      this.height = height;
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH24_STENCIL8, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.TEXTURE_2D, this.texture, 0);
      gl.drawBuffers([gl.NONE]);
      gl.readBuffer(gl.NONE);
      this.failed = gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, source);
      if (this.failed) return false;
    }
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.target);
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, source);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    return true;
  }

  dispose(): void {
    this.gl.deleteFramebuffer(this.target);
    this.gl.deleteTexture(this.texture);
    this.target = null;
    this.texture = null;
    this.width = this.height = 0;
  }
}
