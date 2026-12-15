export interface ImagePreviewRequest {
  kind: "image"
  title: string
  src: string
  alt?: string
}

export type PreviewRequest = ImagePreviewRequest

export interface PreviewHost {
  openPreview: (preview: PreviewRequest) => boolean
}
