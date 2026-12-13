/** Product Code key, same as normCode() in the API, public.norm_code() in the database and the original ERP:
 *  capitals, spaces, dashes, underscores and leading zeros are ignored ("058221" = "58221"). */
export const normCode = (x: unknown) => {
  if (x == null || x === '') return '';
  return String(x).trim().toLowerCase().replace(/[\s\-_]+/g, '').replace(/^0+/, '') || '0';
};
