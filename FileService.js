import * as uuid from 'uuid';
import * as path from 'path';

class FileService {
  async saveFile(file) {
    const extension = path.extname(file.name) || '.jpg';
    const fileName = uuid.v4() + extension;
    const filePath = path.resolve('static', fileName);
    await file.mv(filePath);
    return fileName;
  }
}

export default new FileService();
