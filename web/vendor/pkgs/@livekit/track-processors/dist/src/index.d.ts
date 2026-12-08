import ProcessorWrapper, { ProcessorWrapperOptions } from './ProcessorWrapper';
import BackgroundTransformer, { BackgroundOptions, FrameProcessingStats, SegmenterOptions } from './transformers/BackgroundTransformer';
export * from './transformers/types';
export { default as VideoTransformer } from './transformers/VideoTransformer';
export { ProcessorWrapper, type BackgroundOptions, type SegmenterOptions, BackgroundTransformer, type ProcessorWrapperOptions, };
export * from './logger';
/**
 * Determines if the current browser supports background processors
 */
export declare const supportsBackgroundProcessors: () => boolean;
/**
 * Determines if the current browser supports modern background processors, which yield better performance
 */
export declare const supportsModernBackgroundProcessors: () => boolean;
type SwitchBackgroundProcessorBackgroundBlurOptions = {
    mode: 'background-blur';
    /** If unspecified, defaults to {@link DEFAULT_BLUR_RADIUS} */
    blurRadius?: number;
};
type SwitchBackgroundProcessorVirtualBackgroundOptions = {
    mode: 'virtual-background';
    imagePath: string;
};
type SwitchBackgroundProcessorDisabledOptions = {
    mode: 'disabled';
};
export type SwitchBackgroundProcessorOptions = SwitchBackgroundProcessorDisabledOptions | SwitchBackgroundProcessorBackgroundBlurOptions | SwitchBackgroundProcessorVirtualBackgroundOptions;
type BackgroundProcessorCommonOptions = ProcessorWrapperOptions & {
    segmenterOptions?: SegmenterOptions;
    assetPaths?: {
        tasksVisionFileSet?: string;
        modelAssetPath?: string;
    };
    onFrameProcessed?: (stats: FrameProcessingStats) => void;
};
type BackgroundProcessorModeOptions = BackgroundProcessorCommonOptions & SwitchBackgroundProcessorOptions;
type BackgroundProcessorLegacyOptions = BackgroundProcessorCommonOptions & {
    mode?: never;
    blurRadius?: number;
    imagePath?: string;
};
export type BackgroundProcessorOptions = BackgroundProcessorModeOptions | BackgroundProcessorLegacyOptions;
/**
 * A {@link ProcessorWrapper} that supports applying effects to the background of a video track.
 *
 * For more info and for how to construct this object, see {@link BackgroundProcessor}.
 */
export declare class BackgroundProcessorWrapper extends ProcessorWrapper<BackgroundOptions, BackgroundTransformer> {
    get mode(): BackgroundProcessorModeOptions['mode'] | 'legacy';
    switchTo(options: SwitchBackgroundProcessorOptions): Promise<void>;
}
/**
 * Instantiates a background processor that supports blurring the background of a user's local
 * video or replacing the user's background with a virtual background image, and supports switching
 * the active mode later on the fly to avoid visual artifacts.
 *
 * @example
 * const camTrack = currentRoom.localParticipant.getTrackPublication(Track.Source.Camera)!.track as LocalVideoTrack;
 * const processor = BackgroundProcessor({ mode: 'background-blur', blurRadius: 10 });
 * camTrack.setProcessor(processor);
 *
 * // Change to background image:
 * processor.switchToVirtualBackground('path/to/image.png');
 * // Change back to background blur:
 * processor.switchToBackgroundBlur(10);
 */
export declare const BackgroundProcessor: (options: BackgroundProcessorOptions, name?: string) => BackgroundProcessorWrapper;
/**
 * Instantiates a background processor that is configured in blur mode.
 * @deprecated Use `BackgroundProcessor({ mode: 'background-blur', blurRadius: 10,  ... })` instead.
 */
export declare const BackgroundBlur: (blurRadius?: number, segmenterOptions?: SegmenterOptions, onFrameProcessed?: (stats: FrameProcessingStats) => void, processorOptions?: ProcessorWrapperOptions) => BackgroundProcessorWrapper;
/**
 * Instantiates a background processor that is configured in virtual background mode.
 * @deprecated Use `BackgroundProcessor({ mode: 'virtual-background', imagePath: '...', ... })` instead.
 */
export declare const VirtualBackground: (imagePath: string, segmenterOptions?: SegmenterOptions, onFrameProcessed?: (stats: FrameProcessingStats) => void, processorOptions?: ProcessorWrapperOptions) => BackgroundProcessorWrapper;
