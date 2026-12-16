import mongoose, { type InferSchemaType } from 'mongoose';

const PostSchema = new mongoose.Schema({
  author: { type: String, required: true, trim: true, maxlength: 100 },
  title: { type: String, required: true, trim: true, maxlength: 200 },
  content: { type: String, required: true, trim: true, maxlength: 100000 },
  picture: { type: String, required: false },
  // Normalized by tags.ts (lower case, letters/digits/dashes); filtering uses the index below.
  tags: {
    type: [String],
    default: [],
    validate: { validator: (tags: string[]) => tags.length <= 5, message: 'A post can have at most 5 tags' },
  },
});

PostSchema.index({ tags: 1 });

// The stored fields, inferred from the schema (one source of truth for the shape of a post).
export type PostFields = InferSchemaType<typeof PostSchema>;

export default mongoose.model('Post', PostSchema);
