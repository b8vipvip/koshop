import { api } from './client'

// Router parameters are decoded slugs, not URL fragments. Keep the detail
// lookup on its intended single route segment and reject impossible paths.
function catalogSlugSegment(slug: string): string {
    if (typeof slug !== 'string' || !slug.trim() || slug === '.' || slug === '..' || /[\/\\\u0000-\u001f\u007f]/.test(slug)) {
        throw new Error('Invalid catalog slug')
    }
    return encodeURIComponent(slug)
}

export const productAPI = {
    list: (params?: any) => api.get('/public/products', { params }),
    detail: async (slug: string) => api.get(`/public/products/${catalogSlugSegment(slug)}`),
}

export const postAPI = {
    list: (params?: any) => api.get('/public/posts', { params }),
    detail: async (slug: string) => api.get(`/public/posts/${catalogSlugSegment(slug)}`),
}

export const bannerAPI = {
    list: (params?: any) => api.get('/public/banners', { params }),
}

export const categoryAPI = {
    list: (params?: any) => api.get('/public/categories', { params }),
}

export const memberLevelAPI = {
    list: () => api.get('/public/member-levels'),
}
