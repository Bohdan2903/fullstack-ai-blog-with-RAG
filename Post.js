import mongoose from 'mongoose';

const PostSchema = new mongoose.Schema({
  author: { type: String, required: true, trim: true, maxlength: 100 },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  content: { type: String, required: true, trim: true, maxlength: 100000 },
  picture: { type: String, required: false },
});

export default mongoose.model('Post', PostSchema);
