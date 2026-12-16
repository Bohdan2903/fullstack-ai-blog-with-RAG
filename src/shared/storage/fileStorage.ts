// Where uploaded files are kept. The posts module only knows this interface, so the local disk can
// be swapped for object storage (an S3FileStorage with PutObject/DeleteObject) without touching
// validation, naming or the services that use it.
export interface StoredFile {
  // Moves the upload to its final place (express-fileupload's UploadedFile has this method).
  mv(destination: string): Promise<void>;
}

export interface FileStorage {
  // Stores the file under `name` (a server-generated name, never the client's).
  save(name: string, file: StoredFile): Promise<void>;
  // Deletes `name`. A file that is already gone is not an error.
  remove(name: string): Promise<void>;
}
