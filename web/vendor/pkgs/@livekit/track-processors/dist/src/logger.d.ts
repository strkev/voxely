import { getLogger as clientGetLogger } from 'livekit-client';
export declare enum LogLevel {
    trace = 0,
    debug = 1,
    info = 2,
    warn = 3,
    error = 4,
    silent = 5
}
export declare enum LoggerNames {
    ProcessorWrapper = "livekit-processor-wrapper",
    BackgroundProcessor = "livekit-background-processor",
    WebGl = "livekit-track-processor-web-gl"
}
type LogLevelString = keyof typeof LogLevel;
export type StructuredLogger = ReturnType<typeof clientGetLogger>;
declare const _default: StructuredLogger;
export default _default;
/**
 * @internal
 */
export declare function getLogger(name: string): StructuredLogger;
export declare function setLogLevel(level: LogLevel | LogLevelString, loggerName?: LoggerNames): void;
export type LogExtension = (level: LogLevel, msg: string, context?: object) => void;
/**
 * use this to hook into the logging function to allow sending internal livekit logs to third party services
 * if set, the browser logs will lose their stacktrace information (see https://github.com/pimterry/loglevel#writing-plugins)
 */
export declare function setLogExtension(extension: LogExtension, logger?: StructuredLogger): void;
