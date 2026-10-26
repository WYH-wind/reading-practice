-- v1.2.1：文章副标题（新建文章可填写，列表与阅读页展示）
ALTER TABLE articles ADD COLUMN subtitle TEXT NOT NULL DEFAULT '';
