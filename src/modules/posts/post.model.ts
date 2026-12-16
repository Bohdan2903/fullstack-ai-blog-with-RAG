import mongoose, { type InferSchemaType } from 'mongoose';

const PostSchema = new mongoose.Schema({
  author: { type: String, required: true, trim: true, maxlength: 100 },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  content: { type: String, required: true, trim: true, maxlength: 100000 },
  picture: { type: String, required: false },
});

// The stored fields, inferred from the schema (one source of truth for the shape of a post).
export type PostFields = InferSchemaType<typeof PostSchema>;

export default mongoose.model('Post', PostSchema);
