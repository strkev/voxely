import * as vision from '@mediapipe/tasks-vision';
import VideoTransformer from './VideoTransformer';
import { TrackTransformerDestroyOptions, VideoTransformerInitOptions } from './types';
export type SegmenterOptions = Partial<vision.ImageSegmenterOptions['baseOptions']>;
export interface FrameProcessingStats {
    processingTimeMs: number;
    segmentationTimeMs: number;
    filterTimeMs: number;
}
export type BackgroundOptions = {
    blurRadius?: number;
    imagePath?: string;
    backgroundDisabled?: boolean;
    /** cannot be updated through the `update` method, needs a restart */
    segmenterOptions?: SegmenterOptions;
    /** cannot be updated through the `update` method, needs a restart */
    assetPaths?: {
        tasksVisionFileSet?: string;
        modelAssetPath?: string;
    };
    /** called when a new frame is processed */
    onFrameProcessed?: (stats: FrameProcessingStats) => void;
};
export default class BackgroundProcessor extends VideoTransformer<BackgroundOptions> {
    static get isSupported(): boolean;
    imageSegmenter?: vision.ImageSegmenter;
    segmentationResults: vision.ImageSegmenterResult | undefined;
    backgroundImageAndPath: {
        imageData: ImageBitmap;
        path: string;
    } | null;
    options: BackgroundOptions;
    segmentationTimeMs: number;
    isFirstFrame: boolean;
    private log;
    constructor(opts: BackgroundOptions);
    init({ outputCanvas, inputElement: inputVideo }: VideoTransformerInitOptions): Promise<void>;
    destroy(options?: TrackTransformerDestroyOptions): Promise<void>;
    loadAndSetBackground(path: string): Promise<void>;
    transform(frame: VideoFrame, controller: TransformStreamDefaultController<VideoFrame>): Promise<void>;
    update(opts: BackgroundOptions): Promise<void>;
    private drawFrame;
    private updateMask;
}
