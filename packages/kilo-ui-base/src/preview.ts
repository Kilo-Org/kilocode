export interface ImagePreviewRequest {
  kind: "image"
  title: string
  src: string
  alt?: string
}

export interface MermaidPreviewRequest {
  kind: "mermaid"
  title: string
  /** Sanitized SVG markup for the rendered diagram. */
  svg: string
}

export type PreviewRequest = ImagePreviewRequest | MermaidPreviewRequest

export interface PreviewHost {
  openPreview: (preview: PreviewRequest) => boolean
}
