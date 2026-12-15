import Post from './Post.js';
import FileService from './FileService.js';

class PostService {
  async create(post, picture) {
    const fileName = picture ? await FileService.saveFile(picture) : undefined;
    return Post.create({ ...post, picture: fileName });
  }

  async getAll() {
    return Post.find();
  }

  async getOne(id) {
    if (!id) {
      throw new Error('id not provided');
    }
    return Post.findById(id);
  }

  async update(post) {
    if (!post._id) {
      throw new Error('id not provided');
    }
    return Post.findByIdAndUpdate(post._id, post, {
      returnDocument: 'after',
      runValidators: true,
    });
  }

  async delete(id) {
    if (!id) {
      throw new Error('id not provided');
    }
    return Post.findByIdAndDelete(id);
  }
}

export default new PostService();
