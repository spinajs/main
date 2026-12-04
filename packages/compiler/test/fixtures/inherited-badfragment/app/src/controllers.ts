import { BasePath } from '@spinajs/http';
import { StoreController, type FileDto } from '../../dep/crud.js';

@BasePath('files')
export class FilesController extends StoreController<FileDto> {}

@BasePath('archive')
export class ArchiveController extends StoreController<FileDto> {}
